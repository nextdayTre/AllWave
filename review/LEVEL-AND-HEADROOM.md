# Level, headroom, and proportional editing

*Notes for the pre-processing layer. Measured with `node review/level_model.mjs` against the
`AdditiveCore` kernel from `spike/`.*

The goal: let brightness/density/amplitude edits update level **by ratio and proportion**, with no
forward audio render. That is possible, but only if the level law is written in the right variable.

---

## 1. The level law

The engine emits

```
s(n) = Σ_p a_p(n) · sin(θ_p(n))
```

For partials that are distinct and complete enough cycles in the window, the cross terms average to
zero and

```
RMS² = ½ · Σ_p a_p²          (the L2 norm of the column, halved)
```

so `RMS = sqrt(½ · Σ a_p²)`, computed in **O(P) per column** — microseconds, not milliseconds.

This is the useful primitive because a norm composes by proportion:

| edit | effect on level | cost |
|---|---|---|
| amplitude × k (whole image) | RMS × k, exactly | O(1) |
| brightness = per-partial weights `w_p` | energy of each partial × `w_p²` | O(P) |
| density: add/remove a partial | energy ± ½·`a_p²` | O(1) per partial |
| polarity flip | not linear — see §4 | O(P) |

Nothing here needs the audio thread. **Plane work is O(P·C); synthesis is O(P·N).** Keep those
separate and every UI question can be answered without rendering.

### How accurate is it?

Predicted vs measured, 512 partials, 24 slots, gain 1:

| case | measured | predicted | error |
|---|---|---|---|
| density 2 % | 4.85 dB | 5.20 dB | −0.35 |
| density 10 % | 11.85 | 12.24 | −0.39 |
| density 25 % | 15.52 | 16.06 | −0.55 |
| density 50 % | 18.22 | 19.02 | −0.81 |
| density 100 % | 20.47 | 21.99 | −1.52 |
| plasma showreel (breathing) | 17.98 | 19.43 | −1.45 |
| tilt τ=60 | 12.10 | 9.76 | +2.34 |
| tilt τ=8 | 9.18 | 1.51 | **+7.67** |

Good in the mid band (±1.5 dB), bad when the energy is concentrated in the **bottom octave**. That
is not a bug in the model, it is the model's assumption failing: a 16–30 Hz partial completes only
two cycles in a 125 ms slot, so it does not behave like an incoherent sinusoid and its cross terms
do not cancel.

Practical consequences:

- treat the analytic figure as a **relative** level, which is what proportional editing needs;
- if absolute accuracy matters, raise `fMinHz` above ~60 Hz — the bottom octave buys little visual
  utility and costs model accuracy;
- the residual (~1–2 dB) is exactly what the soft-knee limiter is there to absorb.

---

## 2. What still needs one render, and when

Only **calibration**, once per content:

1. render at gain 1 (≈190 ms for 3 s / 512 partials);
2. record `peak` and `rms` → gives the absolute offset and the true peak;
3. store `offset = measuredRms − predictedRms`.

After that, every edit is a proportional update against the same offset. Re-calibrate lazily —
when the low-frequency structure changes materially, or on export if the content is long-lived.
A full render per edit is never necessary.

---

## 3. Peak is not derivable from RMS — because crest is the sound

Crest factor (`peak / RMS`) across content:

| case | N_eff | crest |
|---|---|---|
| tilt τ=8 (low-frequency) | 7.5 | **1.91** |
| tilt τ=60 | 54 | 2.20 |
| density 25 % | 118 | 4.38 |
| density 100 % | 463 | 3.64 |
| plasma showreel | 347 | **5.26** |

A sine is 1.41. Dense image content reaches **5–5.4**, and no `sqrt(2 ln N_eff)` model fits it
(fitted RMSE 1.18 across a 1.9–5.4 range). That is by design: the Schroeder phase law is what
produces the impulse-like attack — the "ping" — and an impulse has a high crest factor. The thing
that makes the sound interesting also makes its peak unpredictable from its level.

So: **estimate peak as `crest_max · RMS` with `crest_max ≈ 6` for dense content**, size the
limiter for that, and take the true peak from the calibration render when you have one. Do not
build a UI meter that claims peak precision it cannot have.

---

## 4. The breathing contrast is an analytic quantity

Per-slot RMS predicted from the plane alone, plasma showreel (alternating polarity):

```
predicted per-slot RMS spans 14.5 .. 22.1 dB   (7.7 dB spread)
+ POS slots mean 16.7 dB   − NEG slots mean 20.9 dB   → 4.2 dB contrast
```

The legacy shape-morph test reports a larger contrast (~10–11 dB), because negative polarity
inverts the image, so a mostly-dark frame becomes mostly-on — dense spectrum, much more energy.

Because this is computable in O(P) per slot, **per-slot gain trim needs no render**:

```
trim_slot = targetRms / predictedRms_slot
```

That removes the breathing pump before the limiter ever sees it. Residual error is the ~1.5 dB
model bias, which the limiter handles.

---

## 5. Headroom: what it buys, and what it does not

Measured cost scales linearly with partials:

| partials | CPU for one stream | max column rate (`rows × cols/s ≤ 16 kHz`) |
|---|---|---|
| 512 | ~6 % of one core | 31.3 cols/s |
| 1024 | ~13 % | 15.6 cols/s |
| 2048 | ~25 % | **7.8 cols/s** |

This is the important correction to "we are less constrained": **CPU headroom does not buy
resolution.** The bound is the time–frequency uncertainty of the signal, not the speed of the
machine. Raising partials *raises* the cost and *lowers* the permitted scan rate — a 1000-column
page at 2048 rows would take 128 s.

Three legitimate uses of the headroom:

1. **Oversample the frequency axis.** More partials than display rows (e.g. 2048 partials into 512
   display rows, four tones per pixel) makes the rendered spectrogram smoother and less aliased at
   the *same* information budget. Partials ≠ pixels.
2. **Stereo.** 2× CPU buys a second independent channel — the natural carrier for the colour
   side-channel (R/G/B), at ~12 % for 512×2.
3. **Slack for the UI and the analyser**, which share the main thread otherwise.

Memory, for planning: planes are `P × C × 4` bytes. 512×1000 = 2 MB per page; 2048×1000 = 8 MB.
Documents need chunked planes, not one array.

---

## 6. Recipe for the pre-processing layer

Keep the plane normalised to `[0, 1]` so the units are stable, then:

```
energy[c]   = Σ_p a²            // O(P) per column
level[c]    = 10·log10(½·energy[c]) + calibrationOffset
peak[c]     ≈ 6 · sqrt(½·energy[c])        // conservative, for metering
trim[slot]  = targetRMS / rms(slot)        // breathing compensation, no render
out         = softKnee(Σ_p a_p·sin(θ_p) · globalGain · trim[slot])
```

Rules that keep this honest:

- brightness and density should be expressed as **per-partial weights** `w_p`, never as a curve
  applied after the plane is built — otherwise the level law no longer applies and you are back to
  guessing;
- if a control does need to reshape pixel values, that is a **plane** operation (O(P·C), still no
  audio render) — just recompute the plane afterwards and re-evaluate the norm;
- the model is **pre-limiter**; never try to invert the limiter to predict level.

---

## 7. On the two smaller points

**Old engine:** agreed, no users and no public release means bit-compatibility is not a constraint.
Stamp `synthVersion` in the recipe anyway — it is one integer and it is much cheaper now than
retro-fitting a migration later.

**Where this leaves the calibration plan:** your fixed-calibration + soft-knee decision still holds.
The model above sits *in front* of it: the trim removes the predictable variation (breathing,
brightness, density), so the fixed gain and the knee only ever handle the unpredictable part
(crest, transients). That is a better split than either one alone.
