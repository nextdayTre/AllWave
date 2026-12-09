# Engine layer

The synthesis backend, behind one interface. Two rules:

1. **One kernel.** `additive-core.js` is imported by the AudioWorklet and by the offline renderer.
   Live and export cannot drift apart because they are the same code.
2. **One contract.** `engine.js` defines `AudioEngine`. The studio, a CLI, or an agent talks to the
   interface, never to a specific backend. Fragment Audio Server, if kept, becomes a second
   implementation.

```
engine.js              AudioEngine contract, registry, assertEngine()
additive-core.js       the deterministic kernel (v2: slot gain + soft knee)
level.js               analytic level model + trim + calibration
timeline.js            the data shape every engine consumes
worklet-processor.js   audio-thread host (timeline playback)
worklet-engine.js      default backend (realtime + offline, zero dependencies)
offline.js             renderOffline / renderViaWorklet / compareRenders
adaptive-adsr.js       4-voice full-range Dynamic-Adaptive ADSR Klein V4 core & router
live-slice-processor.js stereo audio-thread host for live webcam/screen streaming
live-slice-engine.js   browser streaming controller (live STFT tap, mute, voice M/S)
live-video.js          pure video/screen conditioning, slit extractor, test pattern & Chime slice packer
lab/                   browser conformance harness
```

## The timeline

```js
{ P, C, slotDur, freqs, planes[], slotGain? }
```

`planes` is an array of `Float32Array(P*C)`; one plane is one slot (a frame, or a page). `slotGain`
is the per-slot trim from the level model. `makeTimeline()` validates; `validateTimeline()` returns a
list of problems rather than throwing.

## Using it

```js
import { WorkletEngine } from "./engine/worklet-engine.js";
import { LevelModel, calibrate } from "./engine/level.js";
import { makeTimeline } from "./engine/timeline.js";
import { renderOffline } from "./engine/offline.js";

const model = new LevelModel({ P, C, planes });
const tl = makeTimeline({ P, C, slotDur, freqs, planes, slotGain: model.gainTrim() });

const cal = calibrate(tl, renderOffline);          // one render, on content change only
const gain = 0.89 / cal.peak;                      // fixed calibration gain

const engine = new WorkletEngine();
await engine.init({ sampleRate: 48000 });
await engine.prepare(tl, { gain, kneeThreshold: 0.7 });
engine.play();

const wav = renderOffline(tl, { gain, kneeThreshold: 0.7 });   // identical samples
```

## The trim stage

`LevelModel` derives level from the plane with no audio render:

```
RMS = sqrt(½ · Σ_p a_p²)     O(P) per column
```

`gainTrim()` equalises every slot toward the **median** slot level by default (pass a dB value for
an absolute target). The median default matters: an absolute target on hot content clamps every
slot to the same limit and equalises nothing.

Measured on the 24-frame plasma showreel: per-slot spread **10.18 dB → 3.51 dB**. The residual is
the model's low-frequency bias (`review/LEVEL-AND-HEADROOM.md`), not a trim bug.

## Master chain

Every path — live, direct export, worklet export — applies the same chain:

```
core.render(planes, slotGain) → × gain → soft-knee(threshold, ceiling)
```

The knee is memoryless, so block size does not change the result. Confirmed: **max |Δ| = 0.0**
between the direct kernel and the real AudioWorklet through `OfflineAudioContext`, including trim,
gain and limiter.

## Adding a backend (e.g. FAS)

```js
class FasEngine extends AudioEngine {
  static engineId = "fas";
  static capabilities = { realtime: true, offline: false, native: true, methods: [...FAS] };
  // implement init/prepare/play/pause/seek/stop/dispose + position/duration/state
}
registerEngine("fas", FasEngine);
assertEngine(new FasEngine());
```

A backend that cannot render offline is allowed — but then the export path must still use
`additive-core.js`, and the UI must say which engine produced the file.

## Gotchas worth remembering

- **Offline contexts need `processorOptions.play: true`.** A port message posted before
  `startRendering()` can be delivered after the first `process()` call, which shows up as a silent
  first block and a failed bit-exactness check. This cost a debugging cycle; the comment in
  `worklet-processor.js` explains it.
- **`calibrate()` renders with the limiter off.** Measuring a peak through the knee measures the
  knee, not the peak.
- **Trim changes the audio**, so a trim change invalidates any export made before it. Treat
  `slotGain` as part of the content, not as a monitoring preference.

## Conformance

```sh
node test_engine.mjs                 # unit checks, no browser
node test_adaptive_adsr.mjs          # 18 adaptive-ADSR Klein V4, Null −, edge-brake & L2 checks
node review/engine_check.mjs          # browser: contract, trim, live==export, transport
node review/check_synth.mjs           # browser: live webcam/pattern AudioWorklet + STFT boot
```

Browser harness: serve the repo root and open `/src/engine/lab/`.

Current results: unit checks passing, 18/18 adaptive-ADSR checks (`−2.35 dB` edge-brake smear reduction, sparse === dense `max|Δ| = 0`), 19/19 browser engine checks, 5/5 live synth browser checks, worklet vs export **max |Δ| = 0.0**, calibration 185–199 ms per content change, crest 5.08, calibration offset −1.71 dB.

## Not yet done

- Streaming timeline planes for very long multi-page documents (live column streaming is now implemented in `live-slice-engine.js` / `live-slice-processor.js` for real-time video/screen synthesis).
- A transport clock that survives tab suspension.
- The `AudioEngine` contract has no `capabilities` enforcement beyond `assertEngine()`.
- FAS adapter — the contract exists, the implementation does not.
