# Mobile Recon — Galaxy A16 testbed

**Date:** 2026-12-03 · **Scope:** recon only. Nothing was installed on the phone, nothing was built.
**Working copy:** `C:\Users\trevor\Documents\itwave` (branch `main`, HEAD `e69cff5`)

---

## 1. Hardware: connected, but at the lowest permission tier

The phone is present and readable over USB as a **WPD / MTP** device.

| fact | value |
|---|---|
| Windows device name | `Jacob's A16` |
| Path | `This PC\Jacob's A16\Internal storage` |
| USB ID | `vid_04e8 pid_6860` (Samsung MTP composite) |
| Interfaces exposed | USB composite · Mobile USB Modem · Remote NDIS (tethering) — RNDIS *not* currently up |
| Access tier | **MTP only** |
| ADB | **not available** — no `adb.exe` on PATH or disk, and no *Android Composite ADB Interface* in the PnP tree (so USB debugging is off) |
| Served ports now | `127.0.0.1:4173` (`review/serve.mjs`, loopback only) · `:3000` |

What MTP already buys us: browse, copy off, copy on. No shell, no screenshots, no input injection,
no `logcat`.

**To reach the next tier** (on the phone, once): Settings → About phone → Software information →
tap *Build number* ×7 → Developer options → **USB debugging** on → re-plug → accept the RSA prompt.
That single change is what every ADB-based tool below depends on.

---

## 2. What is already staged on the phone

MTP listing of `Internal storage`, copied to [`recon/phone/`](../recon/phone/):

| path | what it is |
|---|---|
| `Download/phone_studio` | **`phone_studio.zip` (50.6 KB)** — the Python/Termux studio, unpacked and read below |
| `Download/F-Droid` + `douyin-37-8-0` | F-Droid and Douyin APKs staged for sideloading (F-Droid is the Termux source) |
| `Download/9b29fc2f-….wav` | 9.20 s mono / 44.1 kHz / 16-bit WAV (396 KB) |
| `Documents/test_120_1sec_window_encoded/` | `8kbps` / `16kbps` / `32kbps` variants — an MP3 bitrate-survival sweep already run |
| `Documents/novelty_encoded/`, `Documents/keen-hawking/` (a Cargo project) | prior on-phone experiments |
| `DCIM/Screenshots/…_Spectrogram` ×2, `…_SpectralView Analyzer` | **spectrogram captures — see §2.1** |

### 2.1 The screenshots are the real mobile evidence

Pulled off the phone as-is:

![Spectrogram app — single tone, 1.1 kHz band](<../recon/phone/Screenshot_20260609_191034_Spectrogram.jpg>)
![Spectrogram app — image-as-audio decoded, Note G2 / 97 Hz readout](<../recon/phone/Screenshot_20260609_191104_Spectrogram.jpg>)
![SpectralView Analyzer — the AllWave test card, read through a generic Android analyzer](<../recon/phone/Screenshot_20260613_135518_SpectralView Analyzer.jpg>)

The third is the important one: it is the **audio-as-video test card read back through a
third-party Android analyzer** — the analytic Morlet pulse pair, 1 kHz blobs and 2 kHz spikes, all
legible. That closes the "does the format survive a stranger's app on a phone speaker → mic path"
question in practice, on this hardware, before we write a line of mobile code.

### 2.2 `phone_studio.zip` — a working mobile studio already exists (different lineage)

It is **not** the AllWave JS app. It is the Harmor/Pipeline Studio line
(`C:\Users\trevor\Documents\Mr_Professional_Esq\Harmor_research\`), re-hosted for Termux:

```
phone_studio.py      stdlib HTTP server + ONE embedded mobile page (8765)
harmor/              engine, image_synth, img_mix, notes, timbre, wavio,
                     display/{spectrogram,waveform,colormaps,audio_io,
                              source_profile,timecode}, pipeline_analysis
pipeline/            preprocess, synth, decode, metrics
verify_phone_studio.py   7 checks, no browser needed
```

| it does | it does not |
|---|---|
| camera roll → preprocess → synth → STFT → `SSIM/PSNR/NCC` | no spectrogram *instrument* UI, no planes/timeline/arc cover |
| `/render` (full) + **`/relight`** (re-color with no resynth) | no L2 payload, no deeplink, no agent/MCP surface |
| 4 views: spectrogram · waveform · round-trip · encoded | 16-bit mono PCM only, one global `_LAST` render (single-user PoC) |
| wave↔spec blend slider, `go to` timecode, tap-to-cursor | no touch pinch/zoom on the plot |
| 16-bit WAV back to the page's `<audio>` | — |

Its own setup doc (`README_TERMUX.md`) is the accurate install recipe: F-Droid Termux →
`pkg install python python-numpy python-pillow unzip` → `termux-setup-storage` → unzip → run →
open `127.0.0.1:8765` in Chrome on the same phone. Two real constraints it names: **Android kills
background apps** (`termux-wake-lock`, exclude from battery optimisation) and **pip would compile
numpy on-device** (use the `pkg` packages).

---

## 3. The AllWave surface that could go mobile tomorrow

Three candidates, ranked by overhead:

### 3.1 `/studio/` in Chrome for Android — the intended path

`AGENTS.md` already commits to this: *"single-codebase discipline … design desktop-first in
`studio/` … keep synthesis browser-native (`WorkletEngine`, zero external server dependencies like
`fas.exe`)"*. The code is further along than that line implies:

| capability | state | evidence |
|---|---|---|
| viewport meta | present | [`studio/index.html:5`](../studio/index.html#L5) |
| responsive reflow | **3 breakpoints** — 1120 px, 860 px (single column), 640 px | [`studio/studio.css:1321`](../studio/studio.css#L1321), `:1331`, `:1550` |
| touch pan / tap-to-seek | `pointerdown/move/up` + pointer capture; drag pans when zoomed, click seeks | [`studio/studio.js:1909`](../studio/studio.js#L1909) |
| DPR-correct canvas | `devicePixelRatio` re-sizing | [`studio/studio.js:533`](../studio/studio.js#L533) |
| camera roll | hidden `<input type="file" accept="image/png,image/jpeg,image/webp,…,audio/*" multiple>` opened by the drop zone | [`studio/studio.js:1990`](../studio/studio.js#L1990) |
| audio unlock | `ctx.resume()` when suspended | [`studio/studio.js:867`](../studio/studio.js#L867) |
| synthesis | `AudioWorklet` + `OfflineAudioContext`, no server | [`src/engine/worklet-engine.js:44`](../src/engine/worklet-engine.js#L44) |
| payload budget | **741 KB** total across `studio/ + src/ + js/`; 2 canvases in the DOM | measured |

The acoustic target is already specced in [`docs/FOURIER-SPEC.md:160`](FOURIER-SPEC.md#L160):
profile **`mobile-air`** = phone speaker → mic, **linear** axis, 300 Hz–8 kHz, 7.7 kHz band,
256 × 20 cols/s, `outline` conditioning, 6.4–12.8 s. That is the parameter set the A16 speaker/mic
loop should be judged against.

**And it is already wired to the right demo.** `loadTuningFork()`
([`studio/studio.js:185`](../studio/studio.js#L185)) builds a 256×256 tuning-fork card and then
silently applies exactly the mobile conformance stack
([`:193`–`:198`](../studio/studio.js#L193)): `mobile-air`, `condMode = "raw"` (already sparse
luminous contours on black), `cols = 32`, `slotDur = 1`, **`preamble` on, `pilots` on**. That is the
Android litmus test from `FOURIER-SPEC.md:374` — play it from the phone speaker, read the contours in
a stranger's spectrogram app, and CRC16-decode the 1 s L2 Slot-0 preamble — and it is covered by
`test_agent.mjs:230` (`build_timeline` with `source=tuning-fork` + `profile=mobile-air`). This is the
first thing to run on the A16 once the server is reachable.

### 3.2 `studio/consensus.html` — the deliberately mobile-first demo

The only page with its own narrow-viewport block ([`studio/consensus.html:257`](../studio/consensus.html#L257),
`@media (max-width: 680px)`), a single 820×210 canvas, and a one-line audio-unlock
([`studio/consensus.js:44`](../studio/consensus.js#L44)). Per
[`docs/ACOUSTIC-CONSENSUS.md`](ACOUSTIC-CONSENSUS.md) this is the *"clean, mobile-ready demo"* —
1D BitWave line, tap-to-vote, room-capacity ceiling. Cheapest thing to put in front of a classroom,
and it needs no camera roll at all.

### 3.3 Gaps that are real, with the line that causes each

1. **Nothing can be reached from the phone.** [`review/serve.mjs:34`](../review/serve.mjs#L34) binds
   `"127.0.0.1"` — hard-coded, no `--host`. Every LAN/tethering test is blocked by this one line.
2. **Google Fonts is a network dependency at boot**
   ([`studio/index.html:10`](../studio/index.html#L10), three `fonts.googleapis.com` families,
   also in `consensus.html:10`). On a wifi-off phone or a tether with no uplink, first paint waits
   on a third party. Self-host or `font-display: swap` with a local fallback stack.
3. **`AudioContext` is constructed during `init()`, not in the gesture handler**
   ([`src/engine/worklet-engine.js:44`](../src/engine/worklet-engine.js#L44)). Chrome Android will
   create it `suspended`; the `resume()` at [`studio/studio.js:867`](../studio/studio.js#L867) is on
   the play path — needs verifying that calibration-on-boot doesn't try to render first.
4. **No pinch-zoom.** Pan and tap-seek exist; two-finger zoom does not. The `wheel` handler is
   desktop-only ([`studio/studio.js:1895`](../studio/studio.js#L1895) region). A phone user can zoom
   only via the `1:1` / zoom buttons.
5. **Drop zone is drag-oriented.** Click → file picker works on Android, but the affordance copy
   ("drop images") is desktop language; `dragover`/`drop` handlers never fire on touch.
6. **`rows × cols/s ≤ ~16 kHz`** still holds, and `mobile-air`'s 7.7 kHz ceiling is below the
   256 × 20 default — so the phone profile *reduces* the render, which is the right direction for
   battery, but it must be selectable, not assumed.

---

## 4. MCP servers and plugins for Android

Nothing is installed. What exists and what it costs:

| option | transport / runtime | needs | verdict for us |
|---|---|---|---|
| **`Google.PlatformTools`** (winget, v37.0.3) | `adb` binary | USB debugging on | **the prerequisite** — 1 command, no SDK |
| **`Genymobile.scrcpy`** (winget, v5.0.1) | screen mirror + input | adb only (bundles its own) | best *visual* debugging: see the phone on the desktop, no app on the phone |
| **`@mobilenext/mobile-mcp`** (npm `1.0.21`) | stdio MCP over adb | adb + device authorized | the agent-facing one: accessibility snapshots, tap/swipe, app + file ops, screenshots |
| **`droidmind`** (PyPI, `uvx droidmind`) | stdio + SSE MCP over adb | adb | deeper device analysis (logcat, bugreport, properties) than we need for this |
| **`android-mcp-server`** (PyPI, FastMCP) | stdio MCP | adb **+ scrcpy** | same as above plus `scrcpy_start/stop` |
| **`screen-buffer-mcp`** (PyPI) | stdio MCP | adb, scrcpy backend optional | scrcpy-accelerated screenshots (~40 ms vs ~500 ms) |
| **`chrome-devtools-mcp`** | stdio | a Chrome instance | already running on this box; mobile *viewport emulation* is the free half — real-device debugging needs adb port-forward |

### 4.1 Wiring one into DSH

The profile already links local MCP bundles by folder
(`C:\Users\trevor\Documents\BitWave\dsh-mcp` is the canonical shape — `package.json` with
`"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }`, plus a one-row patch file). An Android
bundle would be a copy of that folder with the row swapped:

```yaml
# @local/android-mcp/cordis.patch.yml
- insert:
    - id: android-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: android
        transport: stdio
        command: npx
        args: ['-y', '@mobilenext/mobile-mcp@latest']
        failOnStartupError: true
```

Then `plugin_manager install_bundle` on the folder. **Do not do this before adb exists** — a stdio
server whose prerequisite binary is missing fails at startup, and `failOnStartupError: true` will
surface that as a profile fault on every boot. Order is: platform-tools → USB debugging → verify
`adb devices` → *then* the bundle.

---

## 5. Open-source pieces worth reusing (not re-writing)

**Browser-native (zero new deps, our track):** `AudioWorklet` + `OfflineAudioContext` (already used);
`Canvas2D` with DPR scaling (already used); `PointerEvent` (already used); WebAudio
`AnalyserNode` if a live-input spectrogram is wanted for the speaker→mic loop. The studio needs no
library it does not already vendor.

**If we ever want native/APK:** [Oboe](https://github.com/google/oboe) (AAudio/OpenSL low-latency
out), [TarsosDSP](https://github.com/AnandaAp/TarsosDSPAndroid) (FFT/pitch/onsets in Kotlin),
[paramsen/noise](https://github.com/paramsen/noise) (kissfft JNI wrapper),
[JumpingKeyCaps/RealTimeSpectrogramFFT](https://github.com/JumpingKeyCaps/RealTimeSpectrogramFFT)
(Jetpack Compose spectrogram component), [Klarinet](https://klibs.io/project/vectencia/Klarinet)
(Oboe-backed Kotlin audio). All are avoidable for now — the browser is the shipping surface.

**Third-party analyzers as an independent oracle** (the role the screenshots already played):
F-Droid's [Audio Spectrum Analyzer](https://f-droid.org/packages/org.woheller69.audio_analyzer_for_android/)
(linear/log, all record sources) and [RF Analyzer](https://apt.izzysoft.de/ftp/repo/fdroid/index/apk/com.mantz_it.rfanalyzer?repo=main).
Using someone else's FFT to read our audio is a better conformance test than grading our own output
with our own display code.

**Termux**, if the Python PoC is kept: `python`, `python-numpy`, `python-pillow`, `unzip` from the
F-Droid build (the Play build is stale, per `README_TERMUX.md`).

---

## 6. Recommended path

**Track 0 — zero install, ~10 minutes.** Bind the existing server to the LAN/tether and load
`/studio/` and `/studio/consensus.html` in Chrome on the A16. That tests §3.1 and §3.2 on real
hardware with no new dependency, and it is the only change that unblocks everything else.
Sub-choices: same Wi-Fi (PC is `192.168.1.158` on Ethernet) or **USB tethering** (RNDIS is already
provisioned on the device node, just not enabled) which needs no router at all.

**Track 1 — ~15 minutes, unlocks all agent tooling.** `winget install Google.PlatformTools`, enable
USB debugging on the phone, confirm `adb devices`. Then `Genymobile.scrcpy` for eyes, and
`@mobilenext/mobile-mcp` as the DSH bundle in §4.1 for hands.

**Track 2 — only if the Python PoC stays in the picture.** The zip is already on the phone; Termux +
two `pkg` packages runs it. But it duplicates what `/studio/` does with a worse display and no
payload/agent layer — treat it as a reference implementation for the `/relight` idea
(re-color without resynthesis), not as the mobile product.

**Do not** start a native APK. The `mobile-air` profile, the worklet engine and the responsive
shell are already the mobile story; the missing pieces are one bind address, one font decision and
a pinch gesture.

---

## 7. Revision — live mic is the requirement (2026-12-03)

Priorities, in the order they were given: **navigation simplicity** first, **spectrogram quality**
second, and **live playback + live view from the device microphone** as the thing that must work.
Wi-Fi is up on the phone, so the LAN is available.

### 7.1 The studio has no microphone path at all

Verified by search, not assumption: zero hits for `getUserMedia`, `mediaDevices`, `MediaRecorder`,
`enumerateDevices` or `audioinput` anywhere in the repo. The one analyser in the code
([`studio/studio.js:1474`](../studio/studio.js#L1474)) taps the *playback* graph so the hero can
fill with what is playing. The signal is one-way today: images → synthesis → speakers → analyser.
Mic input closes the loop (room → mic → STFT → display) and is genuinely new, not a port.

Good news: the pieces are already right. `src/engine/stft.js` is a pure dBFS STFT with windows,
gating and reassignment that runs identically in Node and the browser; `src/engine/colormaps.js`
has the palettes; the hero already renders DPR-correct. A mic mode is a new *source* feeding display
code that exists.

### 7.2 Hard blocker: `getUserMedia` needs a secure context — LAN `http://` will not work

Android Chrome will not grant the microphone on `http://192.168.1.158:4173`. On an insecure origin
`navigator.mediaDevices` is not usable and **no permission prompt ever appears** — the feature fails
silently, which is the worst possible failure mode for "paramount". `http://localhost` and
`127.0.0.1` are always secure contexts. So, in increasing friction:

| route to the phone | mic? | cost |
|---|---|---|
| **`adb reverse tcp:4173 tcp:4173`** then `http://localhost:4173` on the phone | **yes** | platform-tools + USB debugging — same install the MCP work needs anyway |
| Termux serving the repo on `127.0.0.1:8765` on the phone | **yes** | file sync on every edit; no desktop iteration loop |
| HTTPS + a CA (`mkcert`) trusted on the device | yes | cert install on Android; renew/trust overhead |
| `chrome://flags/#unsafely-treat-insecure-origin-as-secure` | yes | per-device, easy to forget, dev-only crutch |
| plain LAN `http://192.168.1.158:4173` | **no** | — |

`adb reverse` is the recommendation: localhost, no certificate, no flag, full desktop iteration, and
it is the same prerequisite the MCP servers need. **Install `Google.PlatformTools` + `scrcpy` first;
hold `mobile-mcp`.** For mic work the need is *eyes* (see the spectrogram the phone is drawing),
not *hands* (scripted taps).

### 7.3 Capture settings decide spectrogram quality more than the rendering does

The single largest quality mistake is accepting the browser's defaults. Chrome enables echo
cancellation, noise suppression and auto gain control, all of which are tuned for speech and all of
which *destroy* a spectrogram: AGC pumps the floor between frames, noise suppression notches the
signal, echo cancellation injects its own comb. Request explicitly:

```js
getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false,
                        autoGainControl: false, channelCount: 1, sampleRate: 48000 } })
```

Then the rendering levers, in order of visible effect on a 6-inch screen:

1. **Fill the screen with signal.** Default the view band to `mobile-air` (300 Hz–8 kHz) instead of
   DC–24 kHz. Half the vertical pixels stop being empty, which is a quality *and* simplicity win.
2. **Decouple analysis hop from display columns.** Analyse at ~4× the column rate and aggregate each
   column with **max-hold, not mean** — mean smears transients into mush at phone pixel widths.
3. **Peak-hold decay** on top of the scrolling fill, so a sparse tone stays legible for a second.
4. **Gate ~-90 dB** to hide mic self-noise, and keep the **linear** Hz axis (`FOURIER-SPEC.md:148`
   records that the free mobile apps people compare against are all linear).
5. 2048-pt FFT at 48 kHz = 23 Hz/bin, 43 ms window — the right resolution/CPU balance; the existing
   `stft.js` handles the window and gate maths unchanged.

### 7.4 Navigation: two screens, one primary action each

The desktop layout is 212 / 1fr / 396 px of workbench. On a phone that becomes one column with
everything collapsed. Proposed shape, and nothing else:

- **Live** (opens by default): mic on, spectrogram scrolling, one bottom row —
  `● Live` · `▶ Play` · `⟲`. Tap the plot → freeze with a time cursor ("what did I just hear");
  tap again → resume. Pinch → time zoom. Double-tap → reset.
- **Source** (only for image → audio): the existing camera roll → cards → play, entered by one
  button, not a tab bar.

Everything else (rows/cols/slot/trim, arc cover, agent panel, calibration) moves behind a single
`⋯`. The test for "simple" is that a first-time user can make a sound and see it without being told
where to tap.

## 8. Open questions for the next session

1. Which radio is up on the phone — Wi-Fi (both spectrogram screenshots show a **crossed** Wi-Fi
   icon) or nothing? Determines LAN vs tethering for Track 0.
2. Is Termux actually installed, or only F-Droid staged? (MTP cannot see installed packages.)
3. Does calibration-on-boot fire before the first gesture on Android Chrome (gap §3.3-3)?
4. What is the A16 speaker's real low-end? `mobile-air` starts at 300 Hz; if the phone rolls off
   higher, the tuning-fork contours should be re-anchored above the rolloff rather than boosted.
