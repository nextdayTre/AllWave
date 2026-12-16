# AGENTS.md — AllWave (Spectral Studio)

A spectrogram instrument: images become audio whose spectrum *is* the image. This file is the
onboarding for an agent working on or with the project. The normative contract is
[`docs/AGENT-INTERFACE.md`](docs/AGENT-INTERFACE.md); this is the quick version.

## What exists today

| piece | state |
|---|---|
| `studio/` | unified 5-surface obsidian UI (`index.html` Two-View Studio + 4-Osc 3D Rack + Slide-Over Export/Pre-Flight Drawer; `synth.html` Live Adaptive-ADSR Webcam/Screen Synth; `live.html` Live Mic; `source.html` Image → Air; `consensus.html` Category Wave; shared `suite-shell.css`, `suite-nav.js`, `osc-rack.js`) |
| `src/engine/` | deterministic synthesis kernel + `AudioEngine` contract + worklet backend + live 4-voice adaptive-ADSR Klein $V_4$ streaming synth (`adaptive-adsr.js`, `live-slice-*.js`, `live-video.js`) + Pre-Flight Mastering (`mastering.js`: TPDF/Visual-band noise shaping, 24-bit Bit Meter, DC blocker, sample-accurate codec alignment) + Consensus (`consensus.js`) |
| `src/agent/` | **tool registry**, deeplink codec, shared timeline builder, PNG decode |
| `scripts/agent-cli.mjs` | CLI over the registry, `--json` envelopes |
| `scripts/mcp-server.mjs` | MCP stdio server (JSON-RPC 2.0) over the same registry |
| `studio/bridge.js` | `window.__stpg` in-page bridge + `#stpg-state` |
| `agent/` | generated `manifest.json` + one example envelope per tool |

The agent layer is **additive**: it wraps the existing maths and never changes rendering or default UX.

## Quick start

```sh
node scripts/agent-cli.mjs manifest
node scripts/agent-cli.mjs build-timeline --source demo --json
node scripts/agent-cli.mjs render-audio --source demo --format wav --out out.wav
node scripts/agent-cli.mjs render-audio --source tuning-fork --profile physical-archive --sample-rate 28000 --preamble --out chime15.wav
node scripts/agent-cli.mjs decode-payload --wav chime15.wav --json
node scripts/agent-cli.mjs inspect-triad --hex 8ADEFEDA85210125 --octave-k 2 --width-bits 256 --json
node scripts/agent-cli.mjs encode-payload --rows 512 --cols 12 --numSlots 12 --trim "1,0.5"
node scripts/agent-cli.mjs deeplink --frames 12 --rows 512
node scripts/agent-cli.mjs selftest
```

Serve the UI: `node review/serve.mjs 4173` → <http://127.0.0.1:4173/studio/>.

## Mental model

```
frames (RGBA)  ──►  planes[rows × cols]  ──►  LevelModel  ──►  trim[slots]
                          │                                        │
                          └──────────►  timeline  ◄───────────────┘
                                  │           │
                          render_audio    encode_payload (64 B, L2)
```

- **rows** = frequency resolution, **cols** = horizontal resolution per slot.
- `rows × cols/s ≤ ~16 kHz` is a hard information bound, not a performance one.
- **Trim** equalises slot level analytically (`RMS = sqrt(½·Σa²)`), so level edits need no render.
- The **cover** carries a 64-byte L2 header in an 8×8 macro-block strip; the full recipe rides in
  a PNG `tEXt` chunk (L1).

## Four surfaces

1. **Deep link** — `#stpg=<base64url JSON>` reproduces a project state. The studio parses it on boot,
   keeps the hash in sync with `replaceState`, and re-applies it on `popstate`. Emitted links are
   exact; links carrying values the controls cannot represent are snapped (documented in §4).
2. **In-page bridge** — `window.__stpg`. `getState()` is byte-identical to `#stpg-state`;
   `setState({rows,cols,slotDur,frames})`, `play/pause/setClock/step`, `call(tool,args)`, `subscribe`.
   Setters never throw; exactly one `stpg:ready` and one `stpg:change` fire on mount; no-op writes
   emit nothing. Readiness is `body[data-agent-ready="true"]`.
3. **CLI** — live, `--json` prints only the envelope to stdout.
4. **MCP stdio** — live: `npm run mcp`. Newline-delimited JSON-RPC 2.0; `tools/list` and
   `tools/call` serve the same registry. Tool failures are in-band (`ok:false`), never `isError:true`.

## Where truth lives

- Tool definitions and envelopes: `src/agent/tools.mjs` — **the** contract (8 tools, `v0.2.0`, `schemaVersion: 1`).
- Timeline maths: `src/agent/build.mjs` → `src/engine/level.js`, `js/dsp.js`.
- Triad bridge (`chime-triad/1`, `stpg-vec/1`, `.bitwave.json`, bitwise octave-tiling, Klein $V_4$, Quadrature Endomorphism): `src/agent/triad.mjs` & `src/engine/tracks.js`.
- Payload & acoustic L2 Slot-0 preamble: `studio/payload.js` & `src/engine/preamble.js` (pure, tested in `test_payload.mjs`).
- Deeplink codec: `src/agent/deeplink.mjs`.

Never reimplement any of these in a transport. The CLI, the browser and the MCP server call the same
functions.

## Invariants

- **Deterministic output.** No timestamps, no randomness, fixed key order. Same args → identical
  bytes. `agent/` artifacts are generated and checked; edit the registry, then regenerate.
- **Never throw across a transport.** Failures are `{ok:false, error:{code,message,hint?}}` from a
  closed set of codes.
- **Additive.** Do not change the studio's default rendering to make it agent-friendly.
- **Pure tools.** No DOM. File access is injected through `ctx` by the transport.
- **Simplicity and elegance through design, not force.** Prefer a clean 1D BitWave green waveform and natural waveshaping/nulling over heavy spectrogram text, visual clutter, or over-engineered DSP/crypto machinery.

## Acceptance commands

```sh
node scripts/gen-agent-artifacts.mjs --check   # artifacts match the registry (8 files)
node test_agent.mjs                            # envelopes, errors, determinism, PNG, Triad & live Chime round-trip
node scripts/agent-cli.mjs selftest            # CLI + registry end to end
node review/verify_mcp.mjs                     # 26 MCP checks over stdio (8 tools)
node review/verify_bridge.mjs http://127.0.0.1:4173   # 24 browser checks (needs the server)
node test_engine.mjs && node test_payload.mjs  # the maths underneath
node test_mastering.mjs && node test_consensus.mjs  # pre-flight mastering DSP + category waveshaping
node test_adaptive_adsr.mjs && node review/check_synth.mjs  # 4-voice live adaptive ADSR + synth.html browser check
```

## Resource map

| path | what |
|---|---|
| `docs/AGENT-INTERFACE.md` | normative contract |
| `docs/FOURIER-SPEC.md` | unified Fourier theory, channel profiles, sparse outline SNR, and Chime/BitWave/AllWave triad spec |
| `docs/SUITE-CAUSALITY.md` | plain-English DAW/sound-design Rosetta Stone, wet/dry collapse, cylinder-to-sphere, floor-speed & cross-repo sync checklist |
| `docs/ACOUSTIC-CONSENSUS.md` | real-world mobile & group-chat use case: anonymous classroom voting, pulse checks & trivia via spectral summing, `Ø` null tests & `I/Q` sensor expression |
| `docs/aql_v2_concept_engineering_framework.md` | AQL v2 (Audio Query Language) use-case spec: WAV/PCM cartridges (`AQLX` RIFF chunk), zero-OCR FFT normalized cross-correlation search, and HTTP `Range` retrieval |
| `agent/manifest.json` | generated tool catalogue |
| `agent/examples/*.json` | one envelope per tool |
| `studio/README.md` | UI wiring |
| `src/engine/README.md` | engine contract and measurements |
| `review/LEVEL-AND-HEADROOM.md` | the level law and the bandwidth bound |
| `scripts/mcp-server.mjs` | MCP stdio server |
| `test_agent.mjs` | the agent test suite |

## Downstream 3D destination — The Ramanujan Chime (`Preset #15`)

AllWave audio exports (WAV/MP3 with the 64-byte L2 Slot-0 `'ST'` + CRC16-CCITT preamble from `studio/payload.js` / `studio/preamble.js`) play and decode natively inside the sibling 3D instrument **The Ramanujan Chime** (`C:\Users\trevor\Documents\Ramanujan Sphere`, served at `http://127.0.0.1:8080/`):

- **Canonical demo patch:** **Preset `#15`** (`AllWave Slice — 3D Collapse λ ↔ Plasma-Orb Morph μ`) — deeplink `http://127.0.0.1:8080/?preset=15` (frozen screenshot: `?preset=15&static=1`).
- **True `PCM → L2 → STFT` round-trip:** Defaults to `physical-archive` (Vinyl/WAV, `sr = 28 kHz`), Canny sparse outline conditioning (`outline: true`), and a 24-frame **Plasma-Orb** showreel matching `js/glyph_grid.js` (`buildPlasmaShowreelSequence`), verified through acoustic L2 CRC16 decode and 1024-pt Radix-2 STFT (`STFT | Model` toggle keeps real audio STFT vs. pre-synthesis model explicit).
- **Quadrature Endomorphism & Coherent Wireframe:** `AllWave Morph μ ∈ [0, 1]` exchanges the collapsed 1D waveform and 2D AllWave spectrogram via $\cos^2(\frac{\pi}{2}\mu) + \sin^2(\frac{\pi}{2}\mu) \equiv 1$, while the 26×26 polar wireframe mesh modulates coherently with STFT magnitude, frequency gradient, Event-Cam $\Delta$, and Klein $V_4$ twins.
- **Monitor audio, 3D unwind & ModMatrix tap:** One-click studio-monitor playback with pure-volume mute (`#btnItWaveAudio`, dock-bar `#btnDockMute`, and `6 · Floor WT` — never freezes animation); audio stays steady across the reversible `λ: 1 → 0` 3D unwind while live STFT scanhead, peak frequency, and active-column energy naturally drive the 3D Morlet helix & Klein $V_4$ twins and feed the Chime's `tap_itwave` (`AllWave STFT`) ModMatrix vantage tap.
- **Cross-suite spec:** See `docs/SUITE-CAUSALITY.md` (§5.1) and `Ramanujan Sphere/docs/TRIAD-COMPRESSION-BRIDGE.md`.

## Mobile testbed & cross-target awareness

- **Hardware testbed:** `This PC\Jacob's A16` (Samsung Galaxy A16 over USB / MTP; USB tethering or local LAN for serving `/studio/` during mobile camera-roll, display, and speaker-to-mic spectrogram tests).
- **Live microphone screen:** `studio/live.html` + `studio/source.html` (two screens, one button between them, one display behind both). `src/engine/spectrofield.js` holds the time-indexed columns and exposes a single `project({t0,t1})`; "scrolling" and "time-window" are that same projection, so a frozen frame equals the frame that produced it, and the image screen draws through the identical path. Verify with `npm run test:live` (field units + live canvas + real `getUserMedia`/replay with Chrome's fake device + source screen). **`getUserMedia` requires a secure context** — `npm run phone` sets up `adb reverse tcp:4173 tcp:4173` and opens `http://localhost:4173` on the A16; `npm run phone:check` reports device/Android/Chrome version and active reverses. A plain LAN IP silently refuses the microphone.
- **Single-codebase discipline:** We are **not** building desktop and mobile as separate parallel apps. Design and iterate desktop-first in `studio/`, while staying aware of mobile constraints so decisions do not create rework later:
  - Keep synthesis browser-native (`WorkletEngine`, zero external server dependencies like `fas.exe`).
  - Keep layout/controls responsive and touch-feasible without mutating desktop ergonomics.
  - Preserve mobile-acoustic requirements (`linear` frequency axis, sparse `outline` SNR conditioning, and AudioContext unlock on user gesture).
  - Avoid heavy DOM fan-out (e.g. hundreds of full-size `<canvas>` nodes) that degrades mobile memory/scroll performance.

## Troubleshooting

- `--json` prints nothing useful → the command failed before the registry; check stderr and the
  exit code (2 usage, 3 tool error, 4 internal).
- `E_UNSUPPORTED` on `--format mp3` → that transport has no encoder; the Node CLI supplies one.
- `E_UNSUPPORTED` on `--source files` → that transport cannot read files; use the CLI.
- Artifacts "stale" → run `node scripts/gen-agent-artifacts.mjs` and commit `agent/`.
- Only **PNG** is decodable headlessly. JPEG/WebP work in the studio's *Open images* but not through
  the headless tools.
- `window.__stpg` missing → the bridge installs after the engine starts; wait for
  `body[data-agent-ready="true"]`.
- Deeplink seems ignored → the studio snaps `cols` to 8–48 and `slotDur` to its step list; links it
  emitted itself round-trip exactly.
