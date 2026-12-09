# Five open questions — analysis and recommendations

*Second pass, 2026-11-30. Companion to `REVIEW.md`. Measurements are reproducible:
`node review/storage_study.mjs`.*

The short version, one line each:

| # | Question | Answer |
|---|---|---|
| 1 | Is FAS necessary? | No. Keep it optional; make a browser-native engine the default. License is not the reason. |
| 2 | GUI + video pipeline | Import → Shape → Listen → Ship, two modes, and never materialise 256 frames in the DOM. |
| 3 | Documents/PDF/photo preservation | Reframe as slow-scan TV. It works, at ~1 page per 16–32 s of audio, and it is a *carrier* not a reader. |
| 4 | Cover art as a data channel | Yes, but stop treating it as a hack — it is the chroma/exact channel of a two-layer codec. |
| 5 | MP3 compression delta | Right insight, wrong payload. Store the cause, not the difference: 2.9× smaller *and* decoder-independent. |

The five are not independent. They form a dependency chain:

```
Q1 deterministic engine  ──►  Q5 exact regeneration  ──►  Q4 containers  ──►  Q3 library
```

You cannot promise exact restoration (Q5) until live and offline are the same synth (Q1),
and you cannot ship containers (Q4) until regeneration is trustworthy.

---

## Q1 — Is FAS necessary, and is the license a problem?

### The license is a non-issue

`grz0zrg/fas` v2.0.2 is **BSD-2-Clause**. The only obligation is: *if you redistribute the
binary or source*, reproduce the copyright notice and disclaimer. Pointing users at the upstream
release page is not redistribution, so the demo as it stands carries **zero attribution
obligation**. If you ever bundle `fas.exe` in a release, drop the LICENSE text next to it and you
are done.

So do not let licensing drive this decision. Decide it on engineering grounds.

### The real problems with FAS are different

| Risk | Evidence |
|---|---|
| **Stale, pinned binary** | v2.0.2 is from **April 2021**. Three assets, all `x86_64`: Windows, Linux/JACK, generic. No ARM build, no WASM build. |
| **Impossible on mobile** | The whole model is `ws://127.0.0.1:3003`. A phone has no local server. Your "audio plays on any device" story (Q3/Q4) structurally excludes FAS. |
| **Zero-setup demo dies** | A visitor to GitHub Pages must download a 40 MB zip and run an executable before they hear anything. |
| **You can't hear what you export** | Live playback is FAS (C). Export is `dsp.js` (JS additive). **Two different synthesizers.** The WAV you ship is not the sound FAS played. |

That last one is the important one. For a tool whose entire output is an audio file, live ≠
export is a correctness bug, not a dependency preference. It also means you can never show a
truthful live spectrogram of what is being played — the app cannot tap FAS's output.

### Feasibility of going native

Measured on this machine, plain JS, no WASM: **512 partials render at 12.2× real-time**
(245 ms for 3.00 s of audio). An `AudioWorklet` needs 1×, i.e. roughly **8 % of one core**.

So a native engine is not a research project. It is a day of work, and it buys you:

- the demo works on a clean browser, offline, on any OS and phone;
- live == export, by construction;
- a live analyser → the app can finally draw the *real* spectrogram;
- deterministic output → Q5 becomes possible at all.

### Recommendation

Do not drop FAS. Replace it as the *default*.

```js
// engine/engines.js
export class AudioEngine {           // one interface, two implementations
  prepare(recipe) {}
  render(block) {}                   // identical code path live and offline
  analyse() {}                       // magnitude spectrum of what was actually emitted
}
// worklet-additive.js  — default, zero deps, all platforms, deterministic
// fas-engine.js        — optional "pro timbre pack", desktop x86_64 only
```

What FAS genuinely gives you is its **ten alternative synth engines** (FM, subtractive, formant,
modal, wavetable, bandpass, phase distortion, string resonator). Those are creative tools worth
keeping. What you should not accept is that they are the only way to hear the app at all.

Your `fas_client.js` is already correct and well-isolated — it becomes one implementation of the
interface with no rewrite. Give it a version check and a capabilities probe
(`Wavetable` silently produces silence when `waves_count == 0`).

---

## Q2 — Rebuilding the GUI, and the video pipeline

### Diagnosis of the current UI

It exposes the **implementation graph** rather than the task. Media pool → clips → planes →
event-cam → chroma → seams → cartridge layers, each with its own tab. Six monitor tabs × six dock
tabs = 36 screen states, and none of them says "what do I do next". The rebuild should be a
reduction, not a reskin.

### Proposed structure

**Two modes, four steps.** Studio is linear; Library is for Q3.

```
STUDIO
  ┌────────┬───────────────────────────────────────────────┐
  │ 1 Source│  drop anything here                            │
  │ 2 Shape │  Extraction · Bandwidth · Color               │
  │ 3 Listen│  preview + live spectrogram + transport        │
  │ 4 Ship  │  WAV · MP3 · Cartridge                         │
  └────────┴───────────────────────────────────────────────┘
```

One primary button per step. Everything currently in the six dock tabs becomes either a control
inside step 2/4 or an "Advanced" drawer. The 4-state seam deltas are analysis, not workflow — they
belong in an inspector, not a top-level tab.

### Video pipeline

| Stage | Recommendation | Why |
|---|---|---|
| Demux/decode | **WebCodecs `VideoDecoder` + MP4 demux** for faster-than-real-time, frame-accurate extraction | Seeking a `<video>` per frame is slow and inaccurate |
| Fallback | `<video>` + `requestVideoFrameCallback` | WebCodecs support varies by browser and version; the fallback is not optional. |
| Slice model | One **source object** `{file, in, out, fps, crop}`; derive frames on demand | Never create 256 media entries in the DOM. That is both the perf cliff and the navigational noise. |
| Extraction | `Edges (outline)` · `Motion (event cam)` · `Luma (full frame)` · `Hybrid` | These are orthogonal operators: edges are *spatial* (Sobel/Canny on luma → color ramp), the event camera is *temporal* (frame delta). You already have the temporal one; the outline recolor is the spatial one. |
| Render | Preview at ~240 px in a worker; full render offline; **same engine** | This is the Q1 payoff |

Put the bandwidth dial on the Shape step, because it is the single most consequential control:

```
frames/s [8] × columns/frame [8] = 64 columns/s   (stream rate caps this product)
[Fluid motion]  [Balanced]  [Legible image]
```

---

## Q3 — Preservation: documents, PDFs, photo albums

### Reframe

This is **slow-scan television**. SSTV has transmitted images as audio since 1958, at a few
thousand pixels per second in its fast modes and a few hundred in its slow ones; WEFAX/Hellschreiber
did it for weather maps. Your differentiators are colour, motion, and the generative cartridge — not
the idea itself. That is fine, but it means the design constraints are known, not mysterious.

### The budget

Same conservation law as `REVIEW.md`, now as an information bound:

```
rows × columns/second  ≤  ~B   (B ≈ 16–20 kHz usable bandwidth)
```

Because a column has to be resolvable in time *and* its 512 partials resolvable in frequency:
window length T ≥ 1/Δf, so column rate ≤ Δf, and rows = B/Δf.

Measured capacity (page = 1600×900 source, conditioned to a plane):

| content | rows × cols | time/page | raster (zlib) | 24-bit WAV | 96k MP3 |
|---|---|---|---|---|---|
| text slide | 256 × 1000 | 16 s | **2 KB** | 2.2 MB | 188 KB |
| photo page | 256 × 1000 | 16 s | **215 KB** | 2.2 MB | 188 KB |
| photo page | 512 × 1000 | 32 s | **428 KB** | 4.5 MB | 375 KB |

A 100-page deck is therefore **27–53 minutes of audio**, 19–38 MB as MP3, 225–450 MB as WAV.

### Design consequences

- **Page = one slot.** Seeking to page *n* is seeking to `n × pageDuration`. That is your entire
  library/browse primitive, and it needs nothing but a time offset.
- **Vertical resolution is page height.** 256–512 rows is 256–512 px of page. Good for slides,
  posters, photo albums; marginal for dense body text. If you need more, **tile**: split a page
  into *k* horizontal bands, one slot each, and have the viewer stitch. k=2 doubles vertical
  resolution at 2× the time.
- **The audio is a carrier, not a reader.** An ordinary MP3 player shows nothing. The "any device"
  promise holds only for devices that can draw a spectrogram — including your own app. Say this
  plainly in the pitch; it is the same deal as a PDF needing a reader, and pretending otherwise
  invites the wrong expectations.
- **Separate the three jobs.** Audio carries the shape; a sidecar index carries page order, titles,
  timestamps; the cover carries a thumbnail. Do not overload the audio with the index.

---

## Q4 — Cover art as a second channel

### Facts worth settling first

- The cover is **ID3 metadata, not audio**. Encoding at 96k vs 320k does not change how many bytes
  the artwork can hold. Capacity is independent of bitrate.
- The practical limits are in *players and editors*, not the format: many tools strip or downscale
  artwork above ~1 MB, and social platforms recompress it.
- **WAV has no standard artwork.** The clean options are a custom RIFF chunk (ignored by players,
  effectively unbounded, bit-exact) or an `id3 ` chunk. FLAC has a native `PICTURE` block plus
  lossless audio.

### Measured: what MP3 does to your own synth output

3 s plasma showreel, spectral correlation between the 24-bit source and the decoded MP3:

| kbps | file | spectral corr | mean abs error |
|---|---|---|---|
| 64 | 23.9 KB | **0.37** | 26.3 dB |
| 96 *(your default)* | 35.8 KB | 0.91 | 3.9 dB |
| 128 | 47.7 KB | 0.96 | 2.5 dB |
| 192 | 71.5 KB | **0.985** | 1.1 dB |
| 320 | 119.1 KB | 0.997 | 0.2 dB |

At 64k the spectrogram is destroyed (correlation 0.37 — the image is gone). At 96k it is visibly
degraded. **192 kbps is the honest floor for "the audio shows the image"; 128k is a preview.**
Change the default.

### The right mental model

Stop thinking of the cover as a clever hiding place. Think of it as the **second layer of a
two-layer codec**, exactly like luma + chroma in a JPEG:

| layer | channel | what it carries | readable by |
|---|---|---|---|
| base | the audio spectrogram | shape, motion, luma, the "look" | any spectrogram viewer |
| enhancement | cover / tag / chunk | colour, exact raster, recipe, checksum | your app |

That framing resolves several things at once: it explains why the audio may be lossy, why the
payload must be *generative* rather than a delta, and why a single image needs no steganography at
all — **for one image the cover can simply be the image.**

The 8×8 macroblock trick is then not the default; it is the **resilient** profile, used when the
file will pass through a recompressor (social media, messaging apps). Keep it — it is genuinely
good engineering — but scope it to that threat.

### Container profiles

| profile | audio | payload channel | purpose |
|---|---|---|---|
| `.wav` | 24-bit PCM | custom RIFF `stpg` chunk, zlib payload | archive |
| `.flac` | lossless | `PICTURE` + `VORBIS_COMMENT` | archive that plays everywhere |
| `.mp3` | 192 kbps | `APIC` cover + `PRIV` frame | share |

---

## Q5 — MP3 "compression delta"

### The insight is right; the payload is wrong

Your reasoning — *the synthesizer is the shared origin, so a delta is feasible* — is correct, and
it is the thing that makes this project unusual. But the optimal payload is the **cause, not the
difference**.

Measured on the same 3 s clip:

| payload | size | regenerates |
|---|---|---|
| plane raster, 8-bit | **96.0 KB** raw · **35.7 KB** zlib | the 24-bit WAV exactly |
| sample-domain residual, 16-bit | 281.3 KB | the decoder's output, for one decoder |

Storing the cause is **2.9× smaller uncompressed, ~8× smaller once zlib'd** — and, more
importantly, **decoder-independent**. A residual is relative to one decoder's output: encoder
delay, rounding, libmp3lame version, gapless-tag handling. Your synth is a pure function; store
its inputs and you get the same 24-bit WAV on any machine, forever.

### Restoration model

```
cartridge = audio            (preview; plays anywhere)
          + recipe           (schema version, synth version, every parameter)
          + raster?          (zlib plane or source image, for arbitrary content)
          + sha256           (of the regenerated WAV — verify, don't trust)

restore = render(recipe, raster, synthVersion) → compare hash → done
```

The delta framing only becomes necessary when you want to preserve an *arbitrary* audio file —
music, a recording — where no generator exists. That is precisely the case you are not in. Your
advantage is that you never need a delta. Use it.

### The cost you are taking on

Exact restoration pins you to a synth version forever. Numbers, phase laws, fade shapes — all of it
becomes part of a file format. Mitigate deliberately:

- version the synth (`synthVersion: 3`), and refuse to silently substitute another;
- keep a golden-hash test per recipe in `test_node.mjs` (it already asserts WAV bit depths);
- treat any change to `renderSlotAudio` as a format change requiring a migration note.

---

## Proposed module map

```
src/
  engine/
    engines.js       AudioEngine interface + registry
    worklet-additive.js   default, deterministic, live == offline
    fas-engine.js         optional pro timbre pack
  model/
    project.js       sources, timeline, pages, recipes
    derive.js        source -> planes -> slices  (pure, cached)
  extract/
    image.js  video.js  edges.js  motion.js
  codec/
    wav.js  mp3.js  id3.js  riff.js  png.js  payload.js
  ui/
    studio/   library/   preview/
```

`derive.js` should be pure and cached per `(source, extraction, polarity, cfg)` — that alone fixes
the 113 ms recompute hitch measured in `REVIEW.md`, because a polarity flip stops recomputing
everything.

---

## Sequencing

**v2 — "Studio"** (the product, and the thing worth demoing)
1. Native worklet engine behind the interface; FAS demoted to optional.
2. Video import/slice; the four extraction modes.
3. Four-step UI with the bandwidth dial.
4. WYSIWYG render, 192k MP3 default.

**v3 — "Archive"** (only once v2's engine is deterministic and proven)
5. Document/page mode, tiling, library with seek-to-page.
6. Container profiles, payload chunk, verification, resilient cover profile.

Trying to build v3 on the current architecture would be painful: the archive promise depends on
bit-exact regeneration, which depends on a single deterministic engine, which is Q1.

---

## What I still need from you

1. **Is the archive a *feature* or the *product*?** If it is the product, the UI should be a
   library with a viewer, and Studio is a tool inside it. That changes the information architecture
   more than any of the code above.
2. **Who opens the file?** If the answer is "only our app", the audio is just a durable container
   and you can optimise it for robustness, not for looking pretty in Spek. If the answer is "anyone
   with a spectrogram viewer", legibility in *generic* viewers becomes a hard constraint, and you
   should test in Spek/Audacity/Sonic Visualiser before choosing the frequency grid.
3. **Dense text or slides?** That single decision sets rows/page, page duration, and whether tiling
   is needed at all.

---

## Addendum — "system, not product" changes what you are building

If the value is the *procedure* rather than the app, then the durable artifact is the **format**,
not the software. The closest analogy is PDF: the format is the thing; readers and editors are
products built on it. That means:

- the **spec + reference codec** is the real deliverable, versioned and conformance-tested;
- the Studio is one client; the phone viewer is another; an LLM agent is a third;
- the **recipe is one serialization of the spec**, not the boundary of the system — which is exactly
  why the agent surface should not be "a JSON blob the GUI emits", but a documented, stable contract.

### The vinyl record is the strongest demo — and it adds three constraints

A record carrying a PDF, read by a phone in the room, is the cleanest possible statement of the
idea. It also imposes constraints the digital-only version does not have:

**1. Timebase.** Playback speed error shears the image horizontally. At 62 columns/s, a 0.5 %
speed error over a 32 s page drifts ~10 columns; typical wow/flutter (0.1–0.2 % RMS) leaves a
visible wave on vertical edges. Pitch error is *not* the problem — 0.5 % is under half a row on a
log axis — the **column clock** is. Fix: a leader tone plus a per-page sync marker, measured by the
decoder and resampled out. This is precisely what SSTV's VIS header and WEFAX's phasing signal
exist for; there is sixty years of precedent to copy.

**2. Frequency axis.** Generic phone spectrogram apps default to a **linear** frequency axis. Your
current grid is **logarithmic**. A log-encoded image shown on a linear axis is a non-affine vertical
warp — circles become egg-shaped and text becomes unreadable. For the analog/phone path, generate
on a **linear** grid. Keep log for the musical/instrument mode. Make it `freqAxis: log | linear`
per recipe, not a global setting.

**3. Band and level.** The cutting head and RIAA curve limit you: keep content roughly 200 Hz–12 kHz
(inner grooves lose highs), avoid subsonic content, leave headroom, and default to mono. 33⅓ rpm
gives ~22 min per side — a 5-page PDF at 32 s/page is 2.7 min, so there is plenty of room.

**Conformance test for the spec:** one page that must decode identically from a 24-bit WAV, a
192k MP3, and a vinyl rip. If it survives all three, the format is real.

### Layout: what to take from Photosounder

| Take | Why |
|---|---|
| **The canvas is the hero** — one big view, no tab maze | You currently have 6 monitor tabs; the artifact deserves one surface |
| **One parameter strip, everything visible** | No modal dialogs, no hidden state; compare with your 6 dock tabs |
| **Left rail of tool modes** | Modes belong in a rail, not in a dropdown |
| **Dual units on the axes** (Hz + note names) | For you: Hz + row index, or Hz + page coordinate |
| **Direct manipulation** — paint the spectrum and hear it | The killer feature you do not have: edit the image *as sound* |

| Drop | Why |
|---|---|
| Rotary knobs ringed with four numbers | Unreadable; use a slider + numeric field |
| Controls named after maths ("logarithmic base 1.5") | Name the *outcome* ("Bass boost", "Detail") |
| Single-image editor with no sequence | Photosounder has no timeline; you need pages and order |
| Light theme, no workflow guidance | A spectrogram is light-on-dark; and users need a "next step" |

The synthesis: Photosounder's **one canvas + one bottom strip**, plus your **timeline**.

![Studio layout wireframe](shots/wireframe-studio.png)

Decisions in that mock, in order of importance:

1. **The hero is the spectrum you are authoring, not a video preview.** Today the Video-as-Audio tab
   shows source frames; the artifact is audio. Show the thing you are shipping.
2. **Four-step stepper** (Source → Shape → Listen → Ship) replaces 36 tab states.
3. **Inspector holds the four real decisions** — Source, Extraction, Bandwidth, Color — plus the
   recipe. Everything else is an advanced drawer.
4. **Bandwidth is a first-class widget**, not a hidden side effect of two unrelated dropdowns.
5. **The filmstrip carries page order**, not 256 DOM cards.
6. **A sync tone field**, because the vinyl path needs it.

### On agents

Agreed that the recipe is not the only driver. The way to make that true is to expose the **codec as
a library plus a CLI with `--json`, and an MCP server**, so an agent can render, verify and inspect
containers without the GUI at all. The spec is the contract; the GUI and the agent are both clients
of it. That is a small, well-defined surface — and it is the same surface a future mobile viewer
needs.
