# AllWave — Spectral Studio (*The Infinite Compassion*)

**Images, live video, and discrete registers as deterministic audio whose spectrum *is* the visual.**
100% browser-native `AudioWorklet` additive synthesis (zero external audio server required), paired with a Two-View DAW & Optical Bench, a 4-Oscillator 3D Isometric Wavetable Rack, live Webcam/Screen Klein $V_4$ synthesis, Pre-Flight Codec/Dither Mastering, mobile air-gap mic/source tools, and an 8-tool Agent CLI & MCP stdio interface.

---

## Suite Triage — *The Infinite Compassion* (Ramanujan Chime ⇌ BitWave ⇌ AllWave)

Part of the unified **3D ⇌ 1D ⇌ 2D/4D** Fourier architecture ($\mathcal{S}_d(N) = A_d \cdot (\cos\theta_N, \sin\theta_N)$):

| Tool | Dimension & Role | Primary Surface | Bridge Status | Deep Reference |
|---|---|---|---|---|
| **The Ramanujan Chime** | **3D** continuous hollow-sphere vessel & Morlet generator (`λ, κ` collapse; Preset `#15` $z=0$ AllWave slice) | WebGL vessel + harmonic engine | **Live ⇌ BitWave & AllWave** (`chime-triad/1`, `stpg-vec/1`, Slot-0 L2 WAV/MP3) | `Ramanujan Sphere/docs/VESSEL-CALCULUS.md` · `TRIAD-COMPRESSION-BRIDGE.md` |
| **BitWave** | **1D** discrete Base-16 × 4-bit phase-ring register, binary lane algebra & frame recorder (intentionally FFT-free) | `bitwave-v2.html` + CLI / MCP | **Live ⇌ Chime & AllWave** (`BroadcastChannel('bitwave-feed')`, `.bitwave.json`) | `BitWave/docs/BITWAVE-ECOSYSTEM-MAP.md` · `BitWave/docs/BITWAVE-SEED-CALCULUS.md` |
| **AllWave** | **2D/4D** configurable linear/log spectrogram DAW, continuous ISTFT synthesizer, live webcam/screen Klein $V_4$ synth & physical acoustic/radio carrier | `studio/` UI + CLI + `#stpg=` + MCP | **Live ⇌ Chime & BitWave** (`chime-triad/1`, `stpg-vec/1`, `itwave-slice/1`, Slot-0 L2) | [`docs/FOURIER-SPEC.md`](docs/FOURIER-SPEC.md) · [`docs/SUITE-CAUSALITY.md`](docs/SUITE-CAUSALITY.md) |

---

## Quick Start

```sh
npm run serve
```

Then open any of the five unified surfaces (all linked via the topbar switcher):
- **Spectral Studio:** `http://127.0.0.1:4173/studio/` — Multi-track timeline + 4-Oscillator 3D Isometric Rack, **`Tab`** / **`Pop Out ↗`** for the Expanded Fullscreen Optical Bench (`PCM ⇌ Spec`, Marquee `Hz × ms × dBFS` measurement), and **`Export`** for the slide-over Arc Cover & Pre-Flight Mastering drawer (**MP3 Codec Preview + `Solo Artifacts`**, **Cover JPEG L2 Stress Check**, and **TPDF / `Visual > fMax` Dither + 24-Bit Meter**).
- **Live Adaptive Synth:** `http://127.0.0.1:4173/studio/synth.html` — Real-time Webcam / Screen / Test Pattern → 4-Voice Dynamic-Adaptive ADSR Klein $V_4$ `AudioWorklet` (`+cos` Sustain, `+sin` Grain, `I/Q` Overlap, `−cos` Active Edge-Brake) → `V4` causal bridge ribbon → Live STFT waterfall + L2 WAV capture.
- **Live Mic & Image → Air:** `http://127.0.0.1:4173/studio/live.html` & `studio/source.html` — Phone-first shared `SpectrogramField` display (`npm run phone` sets up `adb reverse tcp:4173 tcp:4173` for Android secure-context mic/camera access).
- **Category Wave (Acoustic Consensus):** `http://127.0.0.1:4173/studio/consensus.html` — Anonymous classroom/group waveshaping polls, Host FM Trust Vector & `Ø` trivia nulling ([`docs/ACOUSTIC-CONSENSUS.md`](docs/ACOUSTIC-CONSENSUS.md)).

---

## Agent Interface (CLI · MCP · Browser Bridge)

One shared 8-tool registry ([`src/agent/tools.mjs`](src/agent/tools.mjs)) serves the Node CLI, MCP stdio (`npm run mcp`), `#stpg=` deeplinks, and the in-page `window.__stpg` bridge:

```sh
node scripts/agent-cli.mjs manifest
node scripts/agent-cli.mjs build-timeline --source demo --json
node scripts/agent-cli.mjs render-audio --source demo --format wav --out demo.wav
node scripts/agent-cli.mjs decode-payload --wav demo.wav --json
node scripts/agent-cli.mjs inspect-triad --hex 8ADEFEDA85210125 --octave-k 2 --width-bits 256 --json
node scripts/agent-cli.mjs deeplink --frames 12 --rows 512
```

- Onboarding: [`AGENTS.md`](AGENTS.md) · Contract: [`docs/AGENT-INTERFACE.md`](docs/AGENT-INTERFACE.md) · UI guide: [`studio/README.md`](studio/README.md) · Catalogue: [`agent/manifest.json`](agent/manifest.json)

---

## Verification

```sh
npm test               # core DSP, engine, payload, agent, spectrofield, adaptive ADSR, mastering & consensus
npm run verify         # checked-in agent artifacts + agent suite + CLI selftest + 26 MCP checks
npm run check:synth    # Live Synth AudioWorklet + real emerald STFT + 4-Osc 3D stacks
npm run test:live      # Galaxy A16 portrait/landscape Live Mic + MediaStream + Source checks
npm run verify:bridge  # 24 Studio bridge & #stpg= deeplink checks (requires `npm run serve`)
```

---

## Folder Map

```text
allwave/
├── studio/             # Unified 5-surface obsidian UI (index, synth, live, source, consensus + osc-rack & suite-nav)
├── src/
│   ├── engine/         # Pure DSP: additive-core, worklet-engine, adaptive-adsr, mastering, stft, spectrofield, tracks, consensus
│   └── agent/          # 8-tool registry, triad parser, timeline builder, deeplink codec, PNG/MP3 helpers
├── scripts/            # agent-cli.mjs, mcp-server.mjs, gen-agent-artifacts.mjs, phone-loop.mjs
├── agent/              # Generated manifest.json + canonical per-tool example envelopes
├── docs/               # FOURIER-SPEC, SUITE-CAUSALITY, AGENT-INTERFACE, ACOUSTIC-CONSENSUS, aql_v2_concept_engineering_framework, MOBILE-RECON
├── review/             # Dev server + headless Chrome verification harnesses
├── js/                 # Legacy DSP, glyph_grid showreels, vendored lamejs & MP3 cartridge helpers
└── index.html          # Legacy Resolve-style Fragment Audio Server (fas.exe) frontend (preserved for reference)
```
