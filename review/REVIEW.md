# Spectral Timeline — technical review

*Reviewed: 2026-11-30 · commit `e69cff5` (main) · local clone in this folder*
*Everything below was verified by running the code, not just reading it.*

---

## TL;DR

The idea is not just cool, it is a genuinely new instrument: **a spectrogram treated as a video
codec, where the "pixels" are oscillators.** Three things carry it:

1. **Event-camera encoding of *motion*, not pixels** (`+ON` advancing → left, `−OFF` receding → right).
   This is the single best design decision in the project. It solves the problem that kills every
   naive image→spectrogram toy: a static background turns into 512 constant tones and the result is
   a drone plus mush. By sending *deltas*, static frames go silent and only arcs, auras and cuts
   speak. It also happens to map beautifully onto stereo.
2. **The FAS WebSocket client is byte-exact.** I checked every packet against the real
   `grz0zrg/fas` v2.0.2 source: BANK / SYNTH / CHN / INSTRUMENT / ACTION / FRAME_DATA / STREAM_INFOS
   all match, field for field. That is unusual — most "protocol" code in demos is hand-waved.
3. **The cartridge is a real artifact.** Export produced a 117.5 KB MP3 whose APIC cover carries the
   recipe in a PNG `tEXt` chunk plus a JPEG-resilient 8×8 macro-block strip. PNG CRC32s verify, the
   ID3 sizes are correct, and it downloaded on the first try.

So the concept is strong and the engineering is more serious than the "toy" framing suggests.
The weaknesses are concentrated in three places: **a hard resolution limit nobody is surfacing**,
**two silent data-corruption paths in the cartridge**, and **some UI/robustness rough edges**.

---

## What I ran

| Check | Result |
|---|---|
| `node test_node.mjs` | 9/9 pass |
| Headless Chrome, real page, `plasma_showreel` | 24 clips · 3.00 s · 422 KB WAV · **383–391 ms** render · peak cut #17 (Δ=0.32) — matches your screenshot exactly |
| Transport | playhead advances 0.40 s → 1.10 s while playing |
| All three showreels | render and auto-play without exceptions |
| Cartridge export → file | 117.5 KB @ 96 k, `spectral_cartridge_secp256k1_96k.mp3` |
| Layout at 1280×800 / 1024×720 | no horizontal overflow — but the top bar wraps (see D6) |
| Console | clean apart from a `404 /favicon.ico` |

Reproduce the numbers: `node review/browser_check.mjs`, `node review/bench_recompute.mjs`,
`node review/spectrogram_study.mjs`.

---

## The one architectural thing worth fixing first

### Your video has a fixed bandwidth, and it is being spent on frame rate

The image is swept horizontally across the slot, so the number of *columns of picture* per frame is

```
columns per frame (C) = slotDuration × streamFPS
```

and the number of frames per second is `1 / slotDuration`. Multiply them:

```
C × frames/sec = streamFPS     ← invariant
```

At the showreel's 8 fps you get **8 columns of picture per frame**. Each frame is literally an
8-pixel-wide image stretched over 512 frequencies. At the 60 fps stream rate the whole project has
~60 "picture columns per second" of bandwidth to divide between motion and detail (64 here, after
rounding 7.5 up to 8). That is why the clip cards in your timeline strip look like soft green
gradients: they *are* 8×512 images.

You can see it directly. Top = the `[P, C]` planes the audio is built from; bottom = the
spectrogram of the audio that comes out:

![8 fps: 8 columns per frame](shots/spec-study-0_125s.png)

At 1 s per frame — same code, same 24-frame plasma sequence, just a slower slot — the rings and the
aura survive into the spectrum:

![1 s per frame: 60 columns per frame](shots/spec-study-1s.png)

Neither is wrong. They are two points on one trade-off curve:

| slot | frames/sec | columns/frame | looks like |
|---|---|---|---|
| 0.125 s | 8 | 8 | fluid motion, unreadable image |
| 0.5 s | 2 | 30 | motion reads, shapes half-formed |
| 1.0 s | 1 | 60 | plasma rings legible, motion slow |

**Recommendation:** stop treating this as a hidden side effect and put it on the dashboard.
One readout — `picture bandwidth: 60 columns/s` — plus two presets, *Fluid Motion*
(8 fps × 8 cols) and *Legible Image* (2 fps × 30 cols / 1 fps × 60 cols). Raise *Stream FPS* to 120
and the whole curve doubles. This is a five-line UI change that turns your strongest physical
constraint into a creative control, and it gives the flipbook a second, very different look for
free.

A second, related lever: the offline WAV does **not** share this constraint. `renderSlotAudio`
interpolates per sample, so the exported audio could sweep 240 columns instead of 8. That would
make the *shared cartridge* sound dramatically more detailed than the live preview. Worth
considering deliberately (and labelling), rather than inheriting the live limit by accident.

---

## Defects, most severe first

### D1 — HIGH · Layer 2 silently reconstructs a different secp256k1 key
`js/mp3_cartridge.js:104` packs only the **low 64 bits** of K:

```js
dv.setBigUint64(14, kVal & 0xFFFFFFFFFFFFFFFFn, true);
```

`unpackLayer2Header` then returns that as a *decimal string* (`mp3_cartridge.js:153`), which
`parseScalarK` re-reads as **hex** whenever it is 16+ digits (`glyph_grid.js:77`):

```js
} else if (/[a-fA-F]/.test(s) || s.length >= 16) { val = BigInt("0x" + s); }
```

So a 256-bit K loses 192 bits *and* gets re-based. The "JPEG-safe fallback" — the reason the whole
dual-layer design exists — silently regenerates the wrong K / K·G with no warning.
This also means *Layer 1 itself* is lossy for large K in a subtle way: the same ambiguity mangles
any recipe whose `kRaw` is stored as a 16+ digit decimal.

### D2 — HIGH · `parseScalarK` misreads every decimal scalar ≥ 16 digits
Same line. Verified:

| input | parsed as | should be |
|---|---|---|
| `123456789012345` | 123456789012345 | ✓ |
| `1234567890123456` | **1311768467284833366** | 1234567890123456 |
| `16045690984833335023` | **103972087252346805112867** | 16045690984833335023 |

The UI says "Scalar K (dec or hex)". A user pasting a plausible decimal scalar gets a different
point with no error. Fix: `0x` prefix → hex; all-digits → decimal; otherwise hex; otherwise throw.

### D3 — MEDIUM · HTML injection through image filenames
`app.js:1236-1240` builds media cards with `innerHTML` and interpolates `m.filename` into both an
attribute and text. `file.name` is attacker-controllable (a dragged file, a zip the user extracts).
A file named `<img src=x onerror=alert(1)>.png` executes. Local-only, but free to fix: build the
card with `textContent`, or escape `& < > " '`.
Good news: no *cartridge* field reaches `innerHTML` — `statusNote` goes through `textContent`.

### D4 — MEDIUM · A hostile cartridge can freeze the tab
`recipe.cols` is passed straight into `renderUniformPixelBoxRGBA` with no clamp
(`app.js:833` → `glyph_grid.js:196`). Measured: `cols:200000` → 726 ms; `cols:5e8` extrapolates to
~30 minutes of frozen tab; `cols:1e9` throws `RangeError`. Same path: a `text` field with 200k
newlines blows the stack via `Math.max(...lines)`. Clamp to `1..66` and validate `Number.isFinite`.

### D5 — MEDIUM · Media Bay is append-only; demos leak
Every showreel / sequence load calls `addMediaFromRGBA` and never clears `mediaPool`; only
`clips` is reset. Each 320×180 frame retains ~0.5 MB (RGBA + canvas + thumbnail). Three demos in
one session → 60 media items and roughly 30 MB, all still rendered in the Media Bay. Importing the
DBZ set repeatedly compounds it. Add a `clearMediaPool()` when a demo/sequence replaces the
timeline, or refcount media by clip.

### D6 — MEDIUM · Top bar breaks below ~1400 px
At 1280×800 the brand, `Connect FAS`, the time readout, `Offline WAV` and `Download WAV` all wrap
into two or three lines:

![1280×800 top bar wrapping](shots/07-1280x800.png)

Laptops are 1280–1512 px. `flex-wrap: nowrap` plus hiding the telemetry span under a media query
would fix it.

### D7 — LOW · Layer 1 and Layer 2 disagree about the same recipe
Absent fields are *fabricated* differently by the two layers: for `{type:"shape_morph",bpm:120}`,
Layer 1 expands with `trailDecay 0.45 / chromaBlue true` (the `??` defaults in `app.js:816`), while
Layer 2 decodes `trailDecay 0 / chromaBlue false`. So the fallback changes the sound, not just the
fidelity. Also `countParam` has no `|| 0` fallback: `framesPerLeg:"x"` writes `NaN` → 0.

### D8 — LOW · Non-ASCII text is mangled in the MP3 tags
`asciiBytes` masks with `& 0x7F` (`mp3_cartridge.js:433`), so `é` → `i` and `→` → a control byte.
Chapter titles are built from clip filenames, and the shape-morph frames are literally named
`01_Tri→Cir_0.png`.

### D9 — LOW · `injectPngTextChunk` fails silently
If no `IEND` is found it returns the original buffer, which the caller cannot distinguish from
success — yet the status line always claims "L1 PNG + L2 8×8 APIC". Return `null` on failure.

### D10 — LOW · FAS methods that silently produce no sound
The method list offers Wavetable (6) and others that need wavetables; with `waves_count == 0` the
server stores `FAS_VOID` and playback is silent with no error. Either filter the list or show a
hint. (Unrelated: `buildFrameDataPacket(..., floatData)` is only ever called with `false`, so the
float branch is dead — but it is asymmetric with `buildBankSettingsPacket` and would corrupt audio
if anyone enabled it.)

### D11 — LOW · `#favicon.ico` 404
Cosmetic, but it is the only console error on the page.

---

## Smaller observations

- **`renderUI()` rebuilds the entire Media Bay and timeline DOM from scratch** on every state
  change, and `recomputeTimelinePlanes()` is fully synchronous. Measured cost for a 100-frame
  flipbook: **113 ms** (85 ms of it in the Hi-Res 240×135 pass). Fine for 24 clips, a visible hitch
  at 256, and it fires on every polarity flip. Per-clip planes depend only on
  `(media, polarity, condMode, cfg)`, so they cache trivially.
- **`drawLoop` never idles** — it repaints and rewrites `hud-time` / `video-frame-badge` every
  animation frame even when paused. Battery cost on a laptop, and DOM writes at 60 Hz.
- **The Video-as-Audio tab shows the source frames**, not the audio. The tab that actually answers
  "what does this sound like" is *Timeline Stream (FAS)*, which is the plane strips concatenated —
  i.e. the spectrogram. Given the bandwidth finding above, that tab deserves to be the hero.
- **`jump-to-cut` vs `isCut` indexing** is consistent but confusing to read: the chip between
  frames *n* and *n+1*, the badge "Frame n+1", and `peakCutIdx` all refer to the same transition.
- The secp256k1 64-slot mode drops the `02/03` parity byte, so it is `K vs x`, not `K vs K·G`. The
  label says so; the "lossless" claim in `mp3_cartridge.js` does not.
- No `prefers-reduced-motion`, no keyboard seeking beyond Space, canvas-only visuals with no ARIA.

---

## What I would do next, in order

1. **Put the bandwidth trade-off on screen** (one readout + two presets). It is the cheapest change
   with the largest effect on how impressive the demo looks, and it reframes the limitation as the
   instrument's main expressive axis.
2. **Fix D1 + D2 together** — one scalar parsing rule and an honest "Layer 2 truncated" flag. This
   is the difference between "lossless cartridge" being true and being marketing.
3. **Fix D3 + D4 + D6** — small, independent, no design risk.
4. **Then** the perf work (plane cache, idle draw loop), if 256-frame sequences are a real use case.

The thing I would *not* change: the event-camera stereo encoding. It is the idea.
