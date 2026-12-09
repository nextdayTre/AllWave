# Worklet engine spike

**Question:** can the browser replace Fragment Audio Server as the synthesis backend, with
*export identical to live playback*?

**Answer: yes, and it is bit-exact.** The AudioWorklet and the offline renderer share one kernel, so
they cannot drift apart. Measured in headless Chrome, 512 partials:

| check | result |
|---|---|
| worklet vs offline renderer, sample-by-sample | **max \|Δ\| = 0.0** (bit-identical) |
| block-size independence, 128- and 4096-sample blocks | **max \|Δ\| = 0.0** |
| render cost, 3 s of audio | 189 ms → **15.3–16.9× real-time** |
| CPU for one real-time stream | **~6 % of one core** |
| live `AudioContext` advances | 1.49 s of audio per 1.5 s wall |
| live output audible (analyser RMS) | 0.24 |
| spectral match vs the current `dsp.js` engine | r = 0.96 |
| dependencies | **0** · no native process · no localhost |

![Spike results](../review/shots/spike-results.png)

## Run it

Serve the repository root over HTTP (the worklet needs a real origin; `file://` will not work):

```sh
npx serve .          # or: python -m http.server
# open http://localhost:3000/spike/
```

It self-tests on load and prints the table above. `▶ Play live` re-runs it and plays through your
speakers.

Verify headlessly:

```sh
node review/spike_check.mjs
```

## How "live == export" is guaranteed

`core.js` is the only implementation of the synthesis. `worklet.js` imports it; the page imports it.
Determinism rests on four rules:

1. **Every output sample is a pure function of its absolute sample index.** No mutable cursor that a
   block boundary could move.
2. **Phase is a `Uint32` accumulator.** Integer addition is exact modulo 2³², so splitting a render
   into 128-sample blocks or one 144,000-sample block gives identical phases.
3. **Segments never straddle a slot boundary**, and a segment's starting phase is recomputed as
   `phase0 + offset·dphase (mod 2³²)`, which is exact in float64 for the ranges involved.
4. **Accumulation order per output sample is always partial 0…P−1.**

The offline test is not a simulation: `OfflineAudioContext` instantiates the *actual* worklet and
runs it on the audio thread, then hands back the rendered buffer. Comparing that to the page's
direct call is a real proof, not a proxy.

Configuration is passed through `processorOptions` rather than `postMessage`, because a message can
race the first `process()` call in an offline context and would show up as a silent first block.

## Findings that affect the rebuild

**1. Loudness is the remaining open problem.** Peak-normalisation (the current offline path) needs a
full render pass — 189 ms here — which is not acceptable on every edit, and cannot be done live at
all. Both paths use the same pre-computed gain so they still match, but the gain must be decided
when the timeline changes. Options to evaluate: a fixed calibration gain plus a soft-knee limiter,
an analytic worst-case bound, or an incremental peak tracker. Do not ship without deciding this:
it is the difference between "sounds the same" and "sounds arbitrary".

**2. The new kernel is not bit-compatible with `dsp.js`.** r = 0.96 in the log-spectrum: same
envelope, different phase construction and fade. That is expected, but it means the synth version
becomes part of the file format — any cartridge written by the old engine will not regenerate
identically under this one. Stamp `synthVersion` in the recipe and keep golden hashes.

**3. ES module imports work inside AudioWorklet in Chrome.** `worklet.js` does
`import { AdditiveCore } from "./core.js"` and it loads. Worth re-checking on Safari and Firefox
before relying on it; the fallback is a build step that inlines the core.

**4. 512 partials is cheap; the ceiling is far above it.** At ~6 % of a core for 512, 2048 partials
would still fit in a worklet — but see `../review/LEVEL-AND-HEADROOM.md`: more partials *lowers* the
permitted column rate, so the headroom buys oversampling and stereo, not resolution.

**5. Latency is fine.** `baseLatency` 10 ms in headless; output latency there is a fake-device
figure and not meaningful. Real-device numbers need a manual check.

## What this does *not* cover

- FAS's ten alternative synth methods (FM, subtractive, formant, modal, wavetable, …). The interface
  should keep them available as an optional engine; this core is the default additive path.
- Streaming planes for very long documents. The spike preloads the whole timeline (98 KB for 3 s).
  A 100-page document at 512×1000 is ~200 MB of float32 — that needs chunked delivery, or int8
  planes expanded on the fly.
- A live spectrogram renderer. The analyser tap exists (the canvas on the right is real live data),
  but drawing it as a proper scrolling spectrogram is UI work, not engine work.

## Next

1. Wrap `AdditiveCore` behind the `AudioEngine` interface and port `renderTimelineAudio` onto it.
2. Decide the loudness strategy (finding 1) — it blocks WYSIWYG export.
3. Add `synthVersion` to the recipe and a golden-hash test to `test_node.mjs`.
