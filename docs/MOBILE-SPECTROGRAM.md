# Mobile Spectrogram MVP — one canvas, three clocks

**Date:** 2026-12-09 · **Status:** plan + design note (no app code changed)
**Supersedes the priority order in** [`MOBILE-COHESION.md`](MOBILE-COHESION.md): the phone's first job is a
clean spectrogram that does **mic** and **one video-as-audio demo**, not the DAW.

---

## 1. The MVP

One page, one `<canvas>`, one `SpectrogramField`, one source switch:

| Mode | Source | Axis / band | Clock (`t1`) | Mic? | Ships |
|---|---|---|---|---|---|
| **MIC** | `getUserMedia` → `AnalyserNode` | **linear** 80 Hz–3 kHz (or `mobile-air` 300–8 k) | `liveNow()` | yes | existing path, cleaned |
| **DEMO** | `WorkletEngine` (Plasma Showreel) | **log** 20 Hz–16.74 kHz | `engine.position` | **no** | new, primitive |
| **RECEIVE** | mic, but phase-locked | linear `mobile-air` | frame-sync PLL | yes | note only (§5) |

This is not two screens. It is the same projection code with a different `t1`:

```js
// studio/live.js:1-10
//   live    t1 = microphone clock        -> right edge follows the room
//   replay  t1 = recorded audio clock    -> same pixels, replayed in sync
//   frozen  t1 = the instant you tapped  -> a still frame you can pan/pinch
```

The Demo is exactly the third clock the file already anticipated: `t1 = audio clock`, with the frames known
instead of heard. The Receiver adds a fourth: `t1 = the transmitter's frame clock`, recovered from a pilot.

---

## 2. Why this is cheap

Everything the demo needs already exists and is pure:

| Piece | Where | What it gives us |
|---|---|---|
| `buildPlasmaShowreelSequence()` | [`js/glyph_grid.js:478`](../js/glyph_grid.js#L478) | 12 procedural frames, 320×180, no assets |
| `demoFrames()` | [`src/agent/build.mjs:19`](../src/agent/build.mjs#L19) | frames → the exact names/RGBA the pipeline expects |
| `buildFromFrames()` | [`src/agent/build.mjs:50`](../src/agent/build.mjs#L50) | frames → conditioned planes → trim → validated timeline |
| `WorkletEngine` | [`src/engine/worklet-engine.js:15`](../src/engine/worklet-engine.js#L15) | real-time additive playback, `position`, `analyser` |
| `SpectrogramField` | [`src/engine/spectrofield.js:33`](../src/engine/spectrofield.js#L33) | time-indexed columns + one `project({t0,t1})` |
| `binsToColumn()` | [`src/engine/spectrofield.js:275`](../src/engine/spectrofield.js#L275) | analyser bins → display rows |
| `live.js` draw/clock/gesture code | [`studio/live.js`](../studio/live.js) | the entire phone display, already tuned on the A16 |
| `suite-shell.css` + `suite-nav.js` | [`studio/`](../studio/) | tokens, topbar, surface menu |

No new DSP, no new renderer, no new assets. The demo is a timeline the phone already knows how to play,
plus the display code the mic already uses.

### The demo recipe (matching the Studio boot demo)

```js
const frames = demoFrames({ totalFrames: 12, width: 320, height: 180 });
const tl = buildFromFrames(frames, {
  profile: "musical-log",   // log 20 Hz – 16.74 kHz (profile floor 16.35 is clamped to 20), the demo's native axis
  rows: 256,                // 512 on desktop; 256 is the phone's truth
  cols: 12,
  slotDur: 0.5,             // 12 frames × 0.50 s = 6.00 s, 24 cols/s
  condMode: "event",        // crisp Event-Cam Δ, static background stays silent
  breathing: true,
  pilots: false,            // clean demo; pilots only in RECEIVE
});
```

The Studio's own demo uses rows 512 / cols 12 / slot 0.5
([`studio.js:58`](../studio/studio.js#L58)–[`:60`](../studio/studio.js#L60), [`studio.js:207`](../studio/studio.js#L207)) —
same 6.00 s, same 12 frames, same log axis. On the phone, halve the rows; everything else is identical.

### The demo, as built (one image, one audio clock)

The first phone build rendered the timeline offline and STFT'd it on the A16: ~10 s of blank screen
before the demo appeared. That is now pre-baked. The phone loads a **384×256 PNG**
([`studio/demo/plasma-stft.png`](../studio/demo/plasma-stft.png)) and the engine only supplies audio and
the playhead:

```js
const engine = new WorkletEngine();
await engine.init();                         // inside the Play tap (Android gesture rule)
await engine.prepare(tl, { trim: true });    // the same timeline the PNG was made from
engine.setLoop(true);
engine.play();

await loadDemoImage();                       // studio/demo/plasma-stft.png, 178 KB

// each animation frame
const pos = engine.position;                 // 0..6 s
ctx.drawImage(DEMO.img, 0, 0, DEMO.W, DEMO.H, 0, 0, plotW, plotH);
// playhead at pos / 6, frame rail at floor(pos / 0.5) + 1
```

The image is generated offline from the same recipe (`outline`, 12 × 0.5 s, log 20 Hz–16.7 kHz) by
[`review/gen_demo_candidates.mjs`](../review/gen_demo_candidates.mjs); `stft-outline-a` was chosen for its
dark floor and readable plasma rings. No mic permission, no room noise, no acoustic round-trip.

This is a **model/STFT composition** view: the whole 6 s is visible from the first frame and the playhead
walks across it. A scrolling-waterfall variant is a later toggle, not a rewrite — the same `t1` clock can
drive `project({t0: t1 - 6, t1})` instead of a fixed `[0, 6]` window.

### What the primitive excludes

- No timeline, source browser, album strip, tracks, rack, export drawer, agent panel.
- No editing, no trim UI, no cover art.
- One demo only (Plasma Showreel); the picker comes later.

That is deliberate: prove the two clocks on one canvas first.

---

## 3. MIC — keep what already works

`studio/live.js` is the right base: 256 rows, capacity 4096, linear band, pause-to-freeze, pan/pinch,
auto dB window, replay. The changes are the ones already listed in
[`MOBILE-COHESION.md`](MOBILE-COHESION.md) §2.3/§10:

1. Fix the stretched empty-state CTA (`#empty .btn { flex: 0 0 auto; }`).
2. Share the header/dock/sheet grammar with the Demo (`m-*` components).
3. Keep the **linear** axis for mic (the apps users compare against are linear — `FOURIER-SPEC.md:148`),
   and label it `linear · 80 Hz–3 kHz` / `mobile-air · 300 Hz–8 kHz`.
4. Add the source switch (`MIC | DEMO`) in the header or a 2-pill segment under it.

The mic path is allowed to stay exactly as tuned on the A16; the demo borrows its renderer, not vice versa.

---

## 4. Screen grammar (one surface, not two products)

```text
┌──────────────────────────────────────────────┐
│ AllWave   [MIC|DEMO]   00:02.15/06.00    ⋯   │  46 px
├──────────────────────────────────────────────┤
│  ● mic on / ▶ Plasma Showreel    linear/log   │  chips
│                                              │
│            S P E C T R O G R A M             │  the only hero
│         (frame ticks in DEMO/RECEIVE)        │
│                                              │
│  frame 6 · 2.50 s          2.00 Hz frame grid│
├──────────────────────────────────────────────┤
│  01 02 03 04 05 [06] 07 08 09 10 11 12       │  frame rail (DEMO only)
├──────────────────────────────────────────────┤
│  Source     ▶ / ■     Bench     Export       │  62 px dock
└──────────────────────────────────────────────┘
```

The concept board is
[`spectrogram-concept.png`](../review/shots/cohesion/spectrogram-concept.png) (source:
[`mobile-spectrogram-concept.html`](../review/mobile-spectrogram-concept.html)).

![One canvas, three clocks — MIC / DEMO / RECEIVER](../review/shots/cohesion/spectrogram-concept.png)

*(Rendered from [`mobile-spectrogram-concept.html`](../review/mobile-spectrogram-concept.html); the PNG lives in
gitignored `review/shots/`, so regenerate with `node review/shot_spectrogram_concept.mjs`.)*

---

## 5. The receiver note — frame-sync frequency

### 5.1 You remembered correctly: the idea exists, as a *timebase* note

It was written down for the vinyl/page path, not for the video demo. The exact lines:

> **1. Timebase.** Playback speed error shears the image horizontally. At 62 columns/s, a 0.5 % speed error
> over a 32 s page drifts ~10 columns; typical wow/flutter (0.1–0.2 % RMS) leaves a visible wave on vertical
> edges. Pitch error is *not* the problem — 0.5 % is under half a row on a log axis — the **column clock** is.
> Fix: a leader tone plus a per-page sync marker, measured by the decoder and resampled out. This is precisely
> what SSTV's VIS header and WEFAX's phasing signal exist for; there is sixty years of precedent to copy.
>
> — [`review/DESIGN-QUESTIONS.md:356`](../review/DESIGN-QUESTIONS.md#L356)–[`:361`](../review/DESIGN-QUESTIONS.md#L361)

and, in the mock's decision list:

> **6. A sync tone field**, because the vinyl path needs it.
> — [`review/DESIGN-QUESTIONS.md:406`](../review/DESIGN-QUESTIONS.md#L406)

The surrounding spec already carries the two ingredients a receiver needs:

- **Parallel columns vs. SSTV line sync** — a burst blanks columns instead of tearing the rest of the image
  ([`FOURIER-SPEC.md:171`](FOURIER-SPEC.md#L171)).
- **Boundary pilots at `fMin`/`fMax`** for frequency-axis calibration and tilt
  ([`FOURIER-SPEC.md:299`](FOURIER-SPEC.md#L299)).
- **A self-describing Slot-0 header** with `slotDurMs` and a reserved flag byte
  ([`FOURIER-SPEC.md:202`](FOURIER-SPEC.md#L202)–[`:211`](FOURIER-SPEC.md#L211),
  [`studio/payload.js:14`](../studio/payload.js#L14)); bits 6–7 are still free.
- **A wall-clock frame streamer** at a chosen fps
  ([`js/fas_client.js:214`](../js/fas_client.js#L214)) — that is the *transmitter's* clock, not a receiver lock.

So: **referenced as an idea, never implemented.** There is no sync tone in `Plasma Showreel`, no frame clock
in `live.js`, and no receiver code anywhere. The demo's frame timing is implicit in `slotDur`.

### 5.2 The design in one table

| Property | Value | Why |
|---|---|---|
| **frame-sync rate** | `f_s = 1000 / slotDurMs` → **2.00 Hz** for the 0.5 s demo | already in the L2 header |
| **sync carrier** | **1 kHz**, ±0 for the first pass | inside `mobile-air`, mid-band, visible in any spectrogram |
| **tick length** | 60 ms (≈1.4 columns at 24 cols/s) | visible, short enough not to smear a frame |
| **tick level** | −26 dBFS | audible as a soft click, far below content |
| **count** | one per frame, leading edge at `t = k · slotDur` | gives an absolute frame grid |
| **leader** | 4 ticks before frame 1 (2 s at 2 Hz) | lets the receiver measure phase before the payload |
| **receiver measurement** | period over 8 frames, phase from the tick's leading edge | ±2 ms period over 8 frames, ±20 ms phase |
| **lock test** | \|drift\| < 0.5 % and jitter < 20 ms | matches the vinyl note's 0.5 % budget |
| **header flag** | `FLAG_FRAME_SYNC = 1 << 6` (0x40) | backward-compatible; old decoders ignore it |

The wording matters: **2 Hz is the frame-sync rate; 1 kHz is the marker frequency.** Either can be called
"the frame-sync frequency"; the spec should name both.

### 5.3 What it calibrates

- **Time axis / column clock** — the receiver snaps its display's frame grid to the measured ticks, so the
  scrolling spectrogram does not shear against the transmitter.
- **Frame phase** — the leading edge gives an absolute `t=0` per frame; the phone can offset its mic latency
  by auto-zeroing on the first lock.
- **Frequency axis (secondary)** — a 1 kHz tick must land on the 1 kHz row. If it doesn't, the speaker/mic
  path has a sample-rate or response offset; the `fMin`/`fMax` pilots remain the primary axis calibration.
- It does **not** recover the image from a generic analyzer; it only makes the phone's own display agree with
  the transmitter's clock.

### 5.4 Header support (small, backward-compatible)

`slotDurMs` is already encoded ([`payload.js:65`](../studio/payload.js#L65)), so the rate is known before
pixel 1. Add one flag:

```js
// studio/payload.js
export const FLAG_FRAME_SYNC = 1 << 6;   // 0x40 — 1 kHz tick once per frame at k*slotDur
```

Encode it as `frameSync` in `encodeLayer2`, decode it in `decodeLayer2`, and set it whenever the renderer
injects the tick. `FLAG_PILOTS` (0x20) stays independent: pilots = frequency rails, frame-sync = time ticks.

### 5.5 How the receiver uses it

1. **Listen** — mic on, `mobile-air` band, 2048-pt FFT at 48 kHz (23 Hz/bin, 43 ms window).
2. **Detect** — track the 1 kHz row's energy; a tick is a 60 ms rectangular burst. Threshold at ~12 dB over
   the local floor.
3. **Measure** — time between leading edges over the last 8 ticks → `T_meas`; compare with
   `T_nom = slotDurMs/1000`. Drift = `T_meas/T_nom − 1`.
4. **Lock** — if `|drift| < 0.5 %` and jitter `< 20 ms`, snap the display's frame grid to the ticks; show
   `FRAME LOCK 2.00 Hz · drift −0.2%`.
5. **Unlock** — otherwise show `SEARCHING` and keep scrolling on the wall clock; never fake a lock.

### 5.6 Injecting the tick into the local demo (≈15 lines)

Playback and reception share the marker, so the demo can prove the receiver on one device:

```js
const osc = engine.ctx.createOscillator();       // 1 kHz
osc.frequency.value = 1000;
const g = engine.ctx.createGain();
g.gain.value = 0;
osc.connect(g).connect(engine.analyser);          // mixes into the analyser AND the master path
osc.start();
const t0 = engine.ctx.currentTime + 0.05;
for (let k = 0; k < tl.planes.length; k++) {
  const at = t0 + k * tl.slotDur;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(0.05, at + 0.004);   // -26 dBFS
  g.gain.setValueAtTime(0.05, at + 0.056);
  g.gain.linearRampToValueAtTime(0, at + 0.060);
}
```

Notes: `AnalyserNode` passes audio through, so tapping `engine.analyser` makes the tick both visible and
audible; the tick is *in* the signal path, which is the point. For a clean demo, gate the feature behind
`?sync=1` until the receiver UI exists.

---

## 6. First slice (the primitive) — 1–2 days

### Files

| File | Change |
|---|---|
| `studio/spectro.html` | new page: header, canvas, frame rail, dock, source segment |
| `studio/spectro.js` | new: mic path borrowed from `live.js`, demo path, one `SpectrogramField` |
| `studio/live.js` | later: extract the shared field/draw into `spectro.js`; keep `live.html` working |

Do **not** touch `studio/index.html`, `studio.css` or `live.html` in the first slice. A separate page proves
the demo without risking the working mic screen.

### Steps

1. **Shell** (0.5 d): `spectro.html` with `suite-shell.css`, the 46 px header, 6 s field, dock, and the
   `MIC | DEMO` segment. Mount `suite-nav` as `live.html` does.
2. **MIC** (0.25 d): copy the `live.js` analyser → `SpectrogramField` → `project` path; freeze/pan/pinch;
   no new maths.
3. **DEMO** (0.5 d): `demoFrames` → `buildFromFrames` → `WorkletEngine`; tap Play inside the gesture;
   draw the same field with the log band; frame ticks and `FRAME n/12`; loop.
4. **Sync tick** (0.25 d): the 1 kHz oscillator schedule behind `?sync=1`; draw the tick row and a
   `2.00 Hz · 12 ticks / 6 s` label.
5. **Verify** (0.25 d): headless at 412×915 for layout + screenshots; A16 via `npm run phone` for audio,
   frame rate, and speaker/mic lock.

### Acceptance

- Cold open at 384×832 (the A16's real CSS viewport at 450 dpi): no horizontal scroll, no clipped control,
  canvas ≥ 60 % of the viewport.
- MIC: permission prompt on tap, linear labels, freeze and tap-to-resume work, no regressions to `live.html`.
- DEMO: one tap starts the 6 s Plasma Showreel via **localhost or HTTPS**; 12 frame ticks; `FRAME n/12`
  advances in sync with audio; loops without a gap; **no mic permission requested**.
- Both modes share the same canvas, colors, type and dock; switching sources does not reload the page.
- 50+ fps on the A16 with one canvas; no audio dropout when the screen is on.

---

## 7. After the primitive

### Getting it onto the phone

Both the mic and the demo need a **secure context** — `getUserMedia` *and* `AudioWorklet` are gated on it,
so a plain LAN `http://192.168.x.x` fails at `audioWorklet` (the page now says so instead of throwing).
The working paths, in order:

| Path | URL | Mic | Demo | Notes |
|---|---|---|---|---|
| **adb reverse** (preferred) | `http://localhost:4173/studio/spectro.html` | yes | yes | `npm run phone:spectro`; needs USB debugging + File transfer mode |
| **Cloudflare quick tunnel** | `https://<name>.trycloudflare.com/studio/spectro.html` | yes | yes | `cloudflared tunnel --url http://127.0.0.1:4173`; no ADB, but public/temporary |
| LAN `http://` | `http://192.168.1.158:4173/...` | no | **no** | `audioWorklet` is undefined outside a secure context |

The A16 test on 2026-12-09 used both: ADB reverse first, then the HTTPS tunnel after the USB link dropped
into tethering mode. The real viewport is **384×832 CSS px** (1080×2340 at 450 dpi, DPR 2.8125), not 412.

1. **Fold the source switch into `live.html`** (one surface, one URL) and delete the duplicate draw code.
2. **`Model | STFT` toggle** on the demo: the known planes (what was authored) vs. the audio's measured
   spectrogram (what actually left the speaker). The desktop bench already has both views; on the phone it
   is a two-pill segment, and it is the honest way to show a "video-as-audio" demo.
3. **Receiver mode** (§5): mic + 1 kHz tick detection + frame-grid lock; show drift, not a fake lock.
4. **Second demo** (BPM Tri→Cir→Tri→Sq morph) behind the same source picker.
5. **PWA/offline**: self-host fonts, cache `spectro.html`, `js/glyph_grid.js`, engine modules; the demo is
   then a no-network instrument.
6. Only then return to the DAW-cohesion phases in [`MOBILE-COHESION.md`](MOBILE-COHESION.md) §9.

---

## 8. Risks and open calls

| Risk | Mitigation |
|---|---|
| Additive demo is CPU-heavy on the A16 | rows 256, cols 12, 12 frames; Worklet streams, no offline render; profile if needed |
| `WorkletEngine.init()` outside a gesture leaves `suspended` | create/resume in the Play tap, as `live.js` already does |
| **`AudioWorklet` is secure-context-only** — not just `getUserMedia` | the demo *and* the mic must be opened at `http://localhost` (adb reverse) or HTTPS; a plain LAN `http://192.168.x.x` throws `audioWorklet` undefined. The page now says so instead of failing silently. |
| Musical-log demo vs. linear mic confuses the axis | show the axis name in the header: `linear · 80 Hz–3 kHz` / `log · 20 Hz–16.7 kHz` |
| A 1 kHz tick is audible / annoying | −26 dBFS, 60 ms, optional `?sync=1`; receiver-only in the field |
| Frame rate ≠ display rate | lock on measured period, not nominal; show `drift` and `SEARCHING` honestly |
| The receiver never sees a clean tick through the phone speaker | test with `mobile-air`, 300 Hz–8 kHz; the tick may move to 1.5 kHz if the A16 rolloff bites |

Open calls: (1) demo axis log or linear — I recommend log, because it is the demo's native recipe and the
Plasma content is broadband; (2) tick carrier 1 kHz vs. 1.5 kHz — 1 kHz first, measured on the A16;
(3) whether the receiver earns a mode in v1 or stays a note until the demo ships.

---

## 9. Citation summary

| Claim | Source |
|---|---|
| The display is one projection with a swappable clock | [`studio/live.js:1`](../studio/live.js#L1)–[`:10`](../studio/live.js#L10) |
| The sync-marker idea was already written down | [`review/DESIGN-QUESTIONS.md:356`](../review/DESIGN-QUESTIONS.md#L356)–[`:361`](../review/DESIGN-QUESTIONS.md#L361), [`:406`](../review/DESIGN-QUESTIONS.md#L406) |
| SSTV line sync vs. parallel AllWave columns | [`docs/FOURIER-SPEC.md:171`](FOURIER-SPEC.md#L171) |
| Boundary pilots calibrate the frequency axis | [`docs/FOURIER-SPEC.md:299`](FOURIER-SPEC.md#L299) |
| The L2 header carries `slotDurMs` and reserved flags | [`docs/FOURIER-SPEC.md:202`](FOURIER-SPEC.md#L202)–[`:211`](FOURIER-SPEC.md#L211), [`studio/payload.js:14`](../studio/payload.js#L14) |
| The demo's native recipe is 12 × 0.5 s, log, 24 cols/s | [`studio/studio.js:58`](../studio/studio.js#L58)–[`:60`](../studio/studio.js#L60), [`:207`](../studio/studio.js#L207) |
| Frames → planes → trim is already a pure function | [`src/agent/build.mjs:50`](../src/agent/build.mjs#L50) |
| The phone already has the display and clock | [`studio/live.js`](../studio/live.js), [`src/engine/spectrofield.js`](../src/engine/spectrofield.js) |
