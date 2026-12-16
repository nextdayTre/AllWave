# AllWave Studio (`studio/`)

The browser-native spectrogram instrument: sources → conditioned planes → deterministic `AudioWorklet` → two-view DAW & Optical Bench → 4-Oscillator 3D Isometric Rack → Pre-Flight Mastering & Arc L2 exports.

```sh
npm run serve    # open http://127.0.0.1:4173/studio/
```

Loads the 12-frame Plasma Showreel demo on boot so the full bench is alive immediately.

---

## Unified Surfaces & Triad Navigation

All five `studio/` surfaces share one obsidian design system ([`suite-shell.css`](./suite-shell.css)) and a lightweight topbar switcher ([`suite-nav.js`](./suite-nav.js)) with a quiet **`Chime · BitWave · ● AllWave`** *Infinite Compassion* triad pill (live `BroadcastChannel('bitwave-feed')` heartbeat + configurable local URLs) and mobile-compact popover collapse:

| Surface | Role | Verify |
|---|---|---|
| [`studio/index.html`](./index.html) | **Spectral Studio** — Two-View Nota-style DAW Timeline ⇄ Fullscreen/Pop-Out Optical Bench, 4-Oscillator 3D Rack, Slide-Over Export & Pre-Flight Drawer | `npm run verify:bridge` |
| [`studio/synth.html`](./synth.html) | **Live Adaptive Synth** — Webcam / Screen / Test Pattern → 4-Voice Dynamic-Adaptive ADSR Klein $V_4$ `AudioWorklet` → Live STFT + V4 Bridge + 4-Osc Rack + L2 WAV Capture | `npm run check:synth` |
| [`studio/live.html`](./live.html) | **Live Mic** — phone-first `0–20 kHz` room microphone spectrogram (`SpectrogramField`, tap-freeze, pan/pinch, replay, offline PWA) | `npm run test:live` |
| [`studio/spectro.html`](./spectro.html) | **Spectro** — unified `0–20 kHz` live Mic + live-STFT Plasma Demo with `Hybrid / Particles / Pixels` toggle and installable offline PWA (`/sw.js`, `manifest.webmanifest`) | `npm run check:spectro` |
| [`studio/source.html`](./source.html) | **Image → Air** — phone-first single-image `mobile-air` playback on the identical `SpectrogramField` display | `npm run check:source` |
| [`studio/consensus.html`](./consensus.html) | **Category Wave** — anonymous classroom/group 1D waveshaping polls, Host FM Trust Vector & `Ø` trivia null | `node test_consensus.mjs` |

---

## Studio Architecture (`index.html`, `studio.js`, `studio.css`, `osc-rack.js`, `keyboard-bench.js`)

```text
images / JSON / WAV ──► conditionFrameSequence ──► planes[P×C] ──► LevelModel ──► trim[slots]
                                                        │                              │
                                                        └──────────► makeTimeline ─────┘
                                                                          │
                      ┌──────────────────────────┬────────────────────────┼───────────────────────┐
                      ▼                          ▼                        ▼                       ▼
              WorkletEngine             Track Bus A/B/Z +          4-Osc 3D Rack         Pre-Flight Mastering
         (live audio + playhead)     Optical Bench (STFT/PCM)    (WT POS ↔ Sync)      (MP3/JPEG/Dither/L2)
```

- **Top Vinyl-Label Transport Bar:** Live `00:00.000 | BAR 01.1 | 48 kHz · cols/s` timecode & pixel-rate placard, transport (`⏮ ▶ ■ ● ⟲`), pitch-invariant speed toggle (`0.5× | 1× | 2×`), **`Bench`** (`Tab`), **`Export`**, Settings (`⚙`), and **`Agent`** (`Ctrl/Cmd+Shift+A`).
- **View 1 — Multi-Track Arrangement Timeline:**
  - Collapsible left **Source Browser** (Albums/Files, Live Capture link, BitWave/Hex Stacks, Demo, Tuning Fork, Project Assets).
  - Full-width **Overview Minimap** with draggable zoom viewport bracket and live playhead.
  - **Master Bench** (`Model | STFT | Video / Flip | Live Play` + `PCM ⇌ Spec` blend + dual Hz/time rulers + measure gridlines), violet **Image / Album** horizontal clip lane, parallel **Track A / Track B / Derived Bus Z** waveform lanes (`M / S / Ø`, Cavity `±r` rails, 4–32b quantization, $\kappa$/$\lambda$ collapse), and a slim synthesis spec strip. **`Video / Flip`** decodes each slot directly from the rendered PCM audio (`Audio STFT`) alongside `Phosphor`, `Event Δ`, and `Orig` A/B views, with `4/8/12 fps` cadence pills and continuous `Loop`.
- **View 2 — Expanded / Pop-Out Optical Bench (`Tab` or `Pop Out ↗`):**
  - Full-viewport `PCM ⇌ Spec` spectrogram with slim left tool rail (**Scrub/Pan**, **Marquee Time × Hz Measure** showing exact `f0–f1 Hz · Δ ms · peak dBFS`, `1:1` zoom reset, `Cavity ±r`, `Grid`, `Settings`) and live bottom Cursor/Selection telemetry.
- **4-Oscillator 3D Isometric Wavetable Rack (`osc-rack.js`):**
  - Shared pure 2D-canvas isometric wireframe module (zero WebGL overhead) used by both **Studio** and **Live Synth** (`OSC 1 +cos Sustain`, `OSC 2 +sin Grain`, `OSC 3 I/Q Overlap`, `OSC 4 −cos Brake`), each with a mini ADSR curve, power/mute, solo, and 3 rotary SVG arc knobs: **`WT POS [SYNC]`** (1:1 locked to the timeline playhead), **`LEVEL`**, and **`PHASE`**.
- **Tactile Piano Keyboard, Live Play Stage & `Ctrl+V` Screenshot Paste (`keyboard-bench.js`):**
  - 3-octave clickable/draggable piano dock (`C3–C6`, octave shift, `Glide` portamento `0–300 ms`, `Hold/Latch`, `Clip/All` loop scope, `QWERTY` keys `A–L`, touch glissando, and WebMIDI input) driving continuous-phase pitch transposition inside the `AudioWorklet` with automatic Nyquist anti-aliasing.
  - **`Live Play` stage tab:** Splits the Master Bench into the active source image/screenshot with a live sweeping scanline (left) and a zero-smoothing real-time scrolling STFT waterfall (right, scrolling right → left so text reads naturally left-to-right as pitch glides).
  - **`Ctrl+V` / `Text Card`:** Paste any clipboard screenshot anywhere in Studio (light-page screenshots auto-invert to luminous ink on black) or render a crisp playable Text Card in one click.
- **Slide-Over `EXPORT & ARC PAYLOAD` Drawer (`Export` button):**
  - Live 512×512 cover with verified 64-byte L2 8×8 macro-block strip (`L2 Slot-0 Verified · 64 B · CRC16 OK`), 2×2 **Channel Profile** pills (`Musical / Log`, `Mobile Air`, `Walkie-Talkie`, `Vinyl / Archive`), `Slot-0 L2 Preamble` & `Pilot Rails` toggles, and 2×2 export buttons (`WAV`, `MP3 Cartridge`, `Cover PNG`, `Recipe JSON`).
  - **Pre-Flight Mastering (`src/engine/mastering.js`):**
    - **Codec Preview:** Selectable `96k–320k` in-browser MP3 encode → `decodeAudioData` → sample-accurate lag alignment (`alignAndDiffCodec`) for **`Dry | MP3 | Solo Artifacts`** right on the STFT bench, plus **Cover JPEG Stress Check (`Q40 / Q65 / Q85` + 8× `Diff`)** verifying live L2 CRC16 survival through lossy JPEG compression.
    - **Dither & Bits:** Analytical **Noise Shaping Curve** overlaid on the active image `[fMin..fMax]` band, selectable `24b / 16b / 12b / 8b / 4b` bit depth, `Off / Rect / TPDF` dither, `Off / High / Visual > fMax` error-feedback shaping (`−18.7 dB` measured in-band noise drop at 8-bit), `DC Blk`, live **24-LED Bit Meter**, and **`Dry | Dithered | Solo Error`** STFT monitoring.

---

## Live Adaptive Synth (`studio/synth.html`)

Real-time webcam, screen/window, and calibration-pattern synthesis through the 4-Voice full-range **Dynamic-Adaptive ADSR Klein $V_4$** `AudioWorklet` (`src/engine/adaptive-adsr.js`, `live-slice-*.js`, `live-video.js`):

- **3-Zone Causal Stage:** Aspect-preserving preview (with **Mirror**, **Cam Rear/Front**, and draggable vertical slit) → live **`V4` vertical frequency bridge ribbon** → real post-synthesis **`SpectrogramField` STFT waterfall** (Hz/time rulers, palette selector, hover Hz readout, tap-to-freeze).
- **Live 4-Oscillator 3D Rack:** Streams directly from `routed.v0..v3` with live per-voice Mute, Solo, Level, and Phase $\phi$ control.
- **Chime Parity & Export:** Instant `Single | 2-Voice I/Q | 4-Voice Klein` A/B, `Freeze Ref` + `Null − / Sum + / Mod ×`, `Stereo I/Q`, `itwave-slice/1` BroadcastChannel sync, and `Capture WAV (L2)` with blind-decodable 64 B Slot-0 preamble.

---

## Mobile Pair (`studio/live.html` & `studio/source.html`)

Phone-first pair sharing one `SpectrogramField` projection (`src/engine/spectrofield.js`), so a frozen frame is byte-identical to the scrolling frame that produced it.

- **Gestures (`live.html`):** tap plot to freeze/resume · drag frozen view to pan · pinch/wheel to zoom time (`1–30 s`) · `● Mic` / `▶ Play` / `⟲ Live` · `⋯` settings sheet.
- **Measured on Galaxy A16 (SM-S166V, Android 16, Chrome 156):** 48 kHz strict constraints (`echoCancellation/noiseSuppression/autoGainControl: false`), 52–90 fps, `liveNow()` wall-anchored smooth display clock, smoothed 20th-percentile auto dB window.
- **Secure context required for mic/webcam:** `npm run phone` configures `adb reverse tcp:4173 tcp:4173` and opens `http://localhost:4173/studio/live.html` (`npm run phone:check` inspects device/reverses).

---

## Agent Surface (`studio/bridge.js`)

```text
#stpg=<base64url JSON>     canonical URL state
window.__stpg              in-page bridge (getState, setState, play/pause/setClock/step, call, subscribe)
#stpg-state                JSON mirror (byte-identical to getState)
body[data-agent-ready]     readiness marker
```

Verify with `node review/verify_bridge.mjs http://127.0.0.1:4173` (24 checks).

---

## Remaining Deliberate Roadmap Items

- **Persistent Photo-Album Storage & Chunked Delivery:** Materializing `planes` lazily + `IndexedDB` local persistence for 100+ photo albums and drag-reorderable clips.
- **Drop-to-Expand Cartridge Ingest:** Reading APIC + PNG `tEXt` back directly into Studio when dropping a previously exported `.mp3` cartridge.
- **Edit-While-Playing Seamless Swap & Undo Stack:** Updating `WorkletEngine` planes without pausing playback + multi-step undo.
