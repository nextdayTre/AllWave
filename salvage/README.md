# Salvage reference — extracted maths from the Harmor / Spectro TV / Loom prototypes

**Status: reference only.** This directory is a reviewable catalogue of the maths recovered
from the old prototypes. It is **not** wired into the instrument, not imported by anything
in `src/`, `studio/`, `js/` or `scripts/`, and has no build step. It exists so design
decisions can be made against exact constants rather than memory.

Verified standalone:

```sh
node salvage/test_salvage.mjs      # 118 checks, zero dependencies
```

Nothing here changes it either way — you can read it, lift a function out, or delete the
directory, without touching the product.

---

## 0. Provenance, and what is *not* mandated

Three prototype families were mined:

| Prototype | Path | Role here |
|---|---|---|
| Harmor research | `C:\Users\trevor\Documents\Mr_Professional_Esq\Harmor_research` | Python engine, display, mutators, workbench |
| Spectro TV | `C:\Users\trevor\Documents\antigravity\keen-hawking` | Rust/egui advanced viewer + settings modal |
| Loom | `C:\Users\trevor\Documents\antigravity\loom-native` | Rust shared-lattice iSTFT, reassignment, export |

### REAPER and Serum 2 were test harnesses, not requirements

Both were **means to an end** during prototyping: the quickest hosts available for
auditioning a 2-D partial matrix and a wavetable while the DSP was being worked out.
They are **not** mandated technologies, required integrations, or roadmap commitments,
and nothing in AllWave depends on either one.

What was worth keeping is only the **container arithmetic** — a float32 stereo WAV whose
two channels are two 2-D planes, and a RIFF metadata chunk declaring a wavetable frame
size. Both are vendor-neutral byte layouts. The host-specific facts (one host's `clm `
tag, one host's magic header float) are quarantined in named constants in
`exporters.js` and flagged at each use, so the adapter can be dropped without anything
else moving.

The same reading applies to **Harmor, RX11 and Wave Candy**: they are references for
*visual quality and control vocabulary*, not products to reproduce. Nothing in this
directory requires an FL Studio, iZotope, or REAPER install.

---

## 1. Inventory against the shopping list

| # | Shopped for | State in the prototypes | Module |
|---|---|---|---|
| 1 | STFT & windowing kernel | 11 windows exact; **flat-top absent**; dB scaling, overlap and reassignment exact | `windows.js`, `spectrum.js` |
| 2 | Colormap LUTs & gamma | all 8 palettes exact, gamma 0.85 exact | `colormaps.js` |
| 3 | Harmor plane mutators | all 10 transforms exact, fully stateless | `mutators.js` |
| 4 | Waveform peak/RMS pyramid | **not implemented** — spec only (Module_3 / TRD / FSD) | `peaks.js` (written fresh) |
| 5 | Exporters | both exact, byte-level | `exporters.js` |

Two gaps, both now filled: **flat-top** (added from the standard 5-term coefficients —
no prototype had it) and the **peak pyramid** (the prototypes only ever had a per-render
O(N) min/max loop; the design here follows their written spec).

---

## 2. Windowing

Eleven windows were recovered verbatim (twelve in the module, with flat-top added).
Where two prototypes disagreed, the formula is identical and only the denominator
convention differed — see §2.1.

| window | formula | sidelobe | source |
|---|---|---|---|
| `rect` | `1` | −13 dB | TRD |
| `hann` | `0.5 − 0.5cos(2πn/D)` | −31.5 dB | TRD, loom, AllWave |
| `hamming` | `0.54 − 0.46cos(2πn/D)` | −42 dB | TRD, loom |
| `blackman` | `0.42 − 0.5c₁ + 0.08c₂` | −58 dB | TRD, loom |
| `blackmanHarris` | `0.35875 − 0.48829c₁ + 0.14128c₂ − 0.01168c₃` | **−92 dB** | TRD, loom |
| `nuttall` | `0.3635819 − 0.4891775c₁ + 0.1365995c₂ − 0.0106411c₃` | **−93 dB** | loom only |
| `kaiser` | `I₀(β√(1−((n−α)/α)²)) / I₀(β)`, α=(N−1)/2, β∈[1,20] | β-driven | TRD |
| `flatTop` | `0.21557895 − 0.41663158c₁ + 0.277263158c₂ − 0.083578947c₃ + 0.006947368c₄` | very low (flag as approximate) | **added** |
| `cos1..4` | `sin^k(πn/D)` | — | TRD |

**Why these matter, in one line each.** Blackman-Harris / Nuttall lift the sidelobe floor
from −31 dB to −92 dB, which is the difference between "faint structure disappears next to
a loud partial" and "it survives". Flat-top trades frequency resolution for *amplitude*
accuracy — it's the window to use when reading a partial's level, not its pitch. Kaiser is
the one continuous knob between those extremes.

### 2.1 The denominator convention (the trap)

```
symmetric : D = N−1   → numpy.hanning, the RX11 TRD tables
periodic  : D = N     → AllWave's js/dsp.js, and every STFT needing COLA unity gain
```

`makeWindow` defaults to **periodic**. Mixing conventions between the window and the COLA
constant puts the frame gain off by a fraction of a bin and shows up as a subtle level
wobble on sustained tones. Pick one — periodic, for analysis — and hold it.

### 2.2 Amplitude normalisation

A bin-centred sinusoid of amplitude `A` reads `A·Σw/2`, so the scale that puts a
full-scale sine at **0 dBFS** is:

```js
sineReferenceScale(w) = 2 / Σw
```

This is the same number as AllWave's existing `normScale = 2.0 / winSum` — verification
that the two implementations already agree on the important part.

---

## 3. Level, overlap, and reassignment

### 3.1 dB and the display gate

```js
AMP_FLOOR = 1e-15                       // -300 dBFS, the log guard
db   = 20*log10(max(mag, AMP_FLOOR))
norm = clamp01((db - lowDb) / (highDb - lowDb))
if (gateDb > lowDb && db < gateDb) norm = 0     // hard floor, NO rescale
```

The gate is a visibility floor, not a compressor: what passes keeps its normal colour
mapping. Defaults found in the wild: Python viewer `−120..+10`, Spectro TV `−80..0`
(the settings screenshot), AllWave `−78` **peak-relative**. Moving AllWave to dBFS is what
makes the floor and ceiling sliders mean absolute things.

Crossed bounds are ordered rather than rejected (the modal lets you drag floor above
ceiling) — `dbToNorm` sorts them and guards a zero-width range.

### 3.2 Overlap and COLA

```
hop = floor(fftSize / overlap)          // default overlap 4 = 75%
periodic Hann COLA sum = 0.5·N/hop      // 1.0 at 50%, 2.0 at 75%
```

`autoZoom` recovers the prototype's zoom heuristic: largest power-of-2 FFT ≤ window/4,
capped 1024..8192, then overlap chosen to land ~4 px per frame.

### 3.3 Reassignment — read the caveat before trusting it

The algorithm is transcribed from `loom-native/src/dsp.rs::process_reassigned`:

```
num  = X_dwin · conj(X)
δω   = Im(num) / |X|² · (N/2π)       [bins]
bin  = round(k + δω);  energy scatters to `bin`
```

Three facts about the original, all verified:

- **It is unwired.** `dsp.rs` is `#![allow(dead_code)]` and its own header says the live
  analyzer is unused. The `fidelity.md` scorecard claims "✅ verified sharpening"; the code
  says otherwise. Treat it as an algorithm to evaluate.
- **Frequency-only.** No time reassignment, so nothing moves between columns.
- **It needs a derivative window**: `dw[i] = 0.5·(w[i+1] − w[i−1])`, central difference.

The port carries a test that would catch a sign inversion: a tone at 20.6 bins must
concentrate on bin 21, not on its mirror. It also verifies energy conservation.

---

## 4. Colormaps

Eight palettes, control points exactly as written. `harmor_thermal` and `harmor_blue`
carry the provenance note "measured from Harmor's right-hand spectrogram panel".

| palette | control points | notes |
|---|---|---|
| `harmor_thermal` | 8 (black → indigo → purple → magenta → orange → yellow-white) | Harmor's onboard Feedback palette |
| `harmor_blue` | 5 (near-black → deep blue → bright blue → pale) | Harmor's IMG-tab gain-plane tint |
| `green_and_white` | 4 | RX11 "green and white" |
| `color` | 10 (full rainbow) | **this is "Companion color"** — the Python `DEFAULT` |
| `viridis` / `inferno` / `magma` | 6 each | matplotlib anchors + artificial black floor |
| `gray` | 2 | linear ramp (useful as a LUT correctness check) |

**Build rule** (must match numpy or the tables drift):
`grid = linspace(0,1,256)` → piecewise-linear interp → `clip(round_half_to_even())`.
numpy rounds ties to **even**; JS `Math.round` rounds ties **up**. `roundHalfToEven` is
implemented for that reason, and the gray palette's identity ramp is used as the proof
that the 0..255 grid is exact.

**Gamma order** — gate, then gamma, then LUT:

```python
if gate > 0: vis = 0 where vis < gate
if gamma != 1: vis = vis ** gamma        # 0.85 = Harmor's onboard default
rgb = lut[round(vis*255)]
```

AllWave currently fuses a gamma into per-channel exponents (`v^2.2`, `v^1.8`). Separating
them is what lets one palette feel like Harmor and another like RX11 without re-tuning.

---

## 5. Plane mutators

All ten, transcribed operation by operation from `workbench/mutators.py`. Every one is
**stateless**: `applyMutators(bank, params)` returns a new bank.

| mutator | maths | cost |
|---|---|---|
| denoise | `a<thr ? 0 : (a−thr)/(1−thr)` | O(PC) |
| gain SCALE | `a^g` (g<1 crushes toward uniform, g>1 expands) | O(PC) |
| sharpen | 5-tap vertical unsharp `.1/.2/.4/.2/.1`, gain ×2.5 | O(PC) |
| formant shift | `src = k·2^(−S/12)`, row lerp, out-of-range → 0 | O(PC) |
| harmonizer | clone to `k·(1+c·step)`, weight `1/(c+0.5)` | O(PC·clones) |
| time blur | 1-pole follower; `a_att = x^0.35·0.96`, `a_dec = x^0.35·0.985` | **O(C)** sequential |
| harmonic blur | Gaussian σ = knob·8, radius `min(P/2, 3σ)`, reflect-pad | O(PC·rad) |
| pluck | `τ = decay_s / linspace(0.25, 2.5, P)` → high partials 10× faster | O(PC) |
| spectral filter | analytic `1/√(1+x^2n)`, `x^n/√(1+x^2n)`, biquad-mag BP/BS | O(PC) |
| filter RES | `res·1.15·exp(−0.5(log₂x / 0.08)²)` — 0.08-octave spike | O(PC) |
| phaser | `a·(1 − mix·(0.5+0.5cos(2π(cycles·p − speed·t + offset))))` | O(PC) |
| prism | `sin(4πk)·k`, ±180 Hz, modes add / mult / fromVol | O(PC) |

Two porting notes:

- **time blur** and **harmonic blur** are the only non-vectorised ones. Both are plain
  loops in JS and still trivial at 516×512.
- Everything ends `clip(a, 0, 1.5)` — deliberately above unity, so later stages can sum
  above 1.0 without being pre-crushed.

Why these exist at all: mutating the partial planes *before* oscillator summation means
no time-domain phase distortion from IIR filters or all-pass phasers, and the display can
render the exact mutated partials without synthesising audio first.

---

## 6. Waveform pyramid (new)

The prototypes had `harmor/display/waveform.py` — 39 lines, a fresh O(N) min/max per
render, no cache. That is precisely what stalls on a long WAV. The **spec** existed in
three places; the code did not:

- `Module_3` §2.4.2 — envelope `max(peak+, |peak−|)` (DC-safe: both extremes), top-half
  `y = floor(env·H/2)`, centred/bottom/full-height as options.
- `TRD` — "precompute tiles at multiple zoom levels: 1×, 2×, 4× … cache the pyramid."
- `FSD` — on zoom-out use box-filter decimation, not nearest-neighbour, or it aliases.

`peaks.js` implements that:

```
level 0 : one bucket per 256 samples → {min, max, rms}
level L : pairs merged (min of mins, max of maxs, count-weighted rms)
draw    : spp ≥ 1 → span from min/max
          spp < 1 → individual sample dots (zoomed past one sample per pixel)
```

One pass up front, then every zoom is **O(width)**. `renderColumns` returns the level it
chose and the resulting samples-per-pixel, so the UI can show which level it's on.

A real off-by-one was caught here by the tests: centred mode used `H` instead of `H−1`
for the span, so full scale overflowed the canvas by one row.

---

## 7. Exporters

Container arithmetic only; see §0 on why the host names are incidental.

**Float32 stereo WAV** — `wFormatTag = 3`, 2 channels, 32-bit, block align 8. No 16-bit
quantisation of plane data.

**Dual-plane matrix** — 16-float header then column-major planes:

```
frame  Ch0              Ch1
0      0.516125 (magic) 2.0 (version)
1      P/1024           C/1024
2      duration/64      f0/1024         (dur clipped 0.05..63, f0 8..1000)
3..7   0                0
8+     amps[p][c]       pitchOct[p][c]  (for c outer, p inner; bottom row = partial 1)
```

**Wavetable chunk** — frame math is the salvageable part:

```
X[k] = A·N/2 · e^(j(φ−π/2))     // sine partial A·sin(2πkt+φ) → rfft bin k
frames = irfft(spec, n=2048), normalised to 0.95
chunk  = "clm " + u32(len) + "<!>2048 00000000 wavetable (<name>)"
         ASCII, NUL-padded to even, appended, RIFF size rewritten
```

---

## 8. What was deliberately left behind

Not salvaged, on purpose:

- every trace of Tkinter, egui, rodio, ringbuf, arc-swap — framework glue;
- `workbench/planes.py`'s `SpectralBank` object (AllWave has its own plane model);
- the prototypes' `#![allow(dead_code)]` habits — where code was unwired, this reference
  says so instead of pretending otherwise;
- host-specific project files, installers, and the `$Temp` / conflict-file debris.

---

## 9. How to review this

Read in this order, roughly by "how much would this change the design":

1. **`spectrum.js` §3.1** — dBFS vs peak-relative. Small change, large consequence.
2. **`colormaps.js`** — the eight palettes; almost free, immediately recognisable.
3. **`mutators.js`** — the actual differentiation; check the two O(C) loops.
4. **`peaks.js`** — the design, not the maths, is what to review.
5. **`windows.js`** — pick the convention, then forget it.
6. **`exporters.js`** — read §0 again before reading the constants.

### Test coverage as documentation

118 checks pin the numbers that matter. A few are literal transcriptions rather than
round-trips, which is the point: if someone "tidies" a coefficient, the suite fails.

| area | pinned |
|---|---|
| windows | every coefficient, periodic vs symmetric, I₀, COLA, coherent gain |
| colormaps | all 8 endpoints, a mid-palette triple, gray identity ramp |
| spectrum | −300 dBFS floor, −6.02 dB at half scale, COLA 1.0/2.0, reassignment sign |
| mutators | neutral = bit-exact identity, statelessness, each transform's direction |
| peaks | bucket maths, merge invariants vs brute force, DC handling, pixel maths |
| exporters | RIFF fields, magic float, column-major order, chunk length fix-up |

Two of those checks failed on first run and were *right* to: symmetric Hann at even
length has no centre sample (the test's assumption was wrong), and crossing the dB bounds
puts 0 dB at 120/130 rather than 0.5. Both are now documented rather than silently
"fixed".
