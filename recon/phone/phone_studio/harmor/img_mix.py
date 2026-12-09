"""IMG MIX -- blend the base timbre under the image gain plane.

Harmor is ONE additive engine: 516 partials, each with a single frequency and
one amplitude per frame. The Timbre section and the image gain plane are two
WRITERS onto that shared stack; the IMG panel's MIX knob plus a blend mode
decide how the two amplitudes combine per partial per frame
(Module_3_Image_to_Synthesis.md pseudocode / Reconciled_Spec.md sec 8) [RECON]:

  REPLACE:   A = img                            (image replaces timbre; mix unused)
  MIX:       A = (1-m)*timbre + m*img           (linear crossfade)
  MULTIPLY:  A = timbre * (1 + m*(img-0.5)*2)   (image modulates timbre:
                                                 0.5 gray = neutral, black cuts
                                                 to (1-m), white boosts to (1+m))

Grid: the blend runs on the IMAGE path's frequency grid (freq[k] = k*f0/DIV
with the image params' divisor) because there is only one partial stack.
Whether the IMG freq menu transposes the timbre alongside the image is
unmeasured [RECON]; the default-patch captures had both on DIV=4, consistent
with a single shared grid.

The timbre spans the FULL partial cap even when the image is shorter. Where
the image doesn't reach, its plane is 0 (manual [FACT]: short images leave
upper partials silent) and the blend law still applies literally [RECON]:
MIX gives those partials (1-m)*timbre; MULTIPLY treats no-image as black and
cuts them to (1-m)*timbre too -- at m=1 a short image silences the timbre's
top end entirely. The relative level between the two planes (white pixel =
1.0 vs timbre a_1 = 1.0) is [GUESS]; `timbre_level` scales the timbre plane.

Phases: one shared set across the whole stack (manual [FACT]: sources share
phase data to avoid cancellation when mixed). The seeded stream is drawn once
over the full stack, so its first H values equal the image-only render's.
"""

from __future__ import annotations

import numpy as np

from harmor.image_synth import (
    MAX_PARTIALS,
    ImageSynthParams,
    image_to_partials,
    partial_divisor,
)
from harmor.timbre import Timbre, timbre_levels

BLEND_MODES = ("replace", "mix", "multiply")


def blend_amplitudes(
    timbre_a: np.ndarray,        # [P]    static timbre spectrum
    img_a: np.ndarray,           # [P, C] image gain plane (zero above image height)
    img_mix: float,
    blend_mode: str,
) -> np.ndarray:
    """The Module-3 blend law, per partial per column -> amps [P, C]."""
    if blend_mode not in BLEND_MODES:
        raise ValueError(f"unknown blend mode: {blend_mode!r} (use {BLEND_MODES})")
    m = float(np.clip(img_mix, 0.0, 1.0))
    t = timbre_a[:, None]
    if blend_mode == "replace":
        return img_a
    if blend_mode == "mix":
        return (1.0 - m) * t + m * img_a
    # multiply: 0.5 gray neutral; clamp guards a negative timbre_level input.
    return np.maximum(t * (1.0 + m * (img_a - 0.5) * 2.0), 0.0)


def blend_image_timbre(
    path: str,
    p: ImageSynthParams,
    t1: Timbre,
    t2: Timbre | None = None,
    timbre_mix: float = 0.0,     # T1<->T2 crossfade (the Timbre section's own MIX)
    img_mix: float = 0.5,        # the IMG panel MIX knob [RECON default]
    blend_mode: str = "mix",
    timbre_level: float = 1.0,
):
    """Image + timbre -> (freqs[P], amps[P, C], col_times[C], phases[P], duration).

    Same contract as image_to_partials / timbre_to_partials: feeds
    engine.render_additive unchanged. REPLACE returns the image path's arrays
    bit-identically (the timbre is not evaluated).
    """
    if blend_mode not in BLEND_MODES:
        raise ValueError(f"unknown blend mode: {blend_mode!r} (use {BLEND_MODES})")

    img_out = image_to_partials(path, p)
    if blend_mode == "replace":
        return img_out
    freqs_i, amps_i, col_times, phases_i, duration = img_out
    H, C = amps_i.shape

    # The full shared stack: the timbre sounds partials the image is too short
    # to reach. H can equal the cap already (tall images are downsampled to it).
    P = int(min(p.max_partials, MAX_PARTIALS))

    a = timbre_levels(t1, P)
    if t2 is not None and timbre_mix > 0.0:
        m2 = float(np.clip(timbre_mix, 0.0, 1.0))
        a = (1.0 - m2) * a + m2 * timbre_levels(t2, P)
    a = a * timbre_level

    img_a = np.zeros((P, C), dtype=np.float64)
    img_a[:H, :] = amps_i

    amps = blend_amplitudes(a, img_a, img_mix, blend_mode)

    k = np.arange(1, P + 1, dtype=np.float64)
    freqs = k * p.f0 / partial_divisor(p)   # image grid extended over the stack

    if P == H:
        phases = phases_i
    elif p.phase_mode == "zero":
        phases = np.zeros(P, dtype=np.float64)
    else:
        # Same seeded stream as the image path, drawn over the full stack:
        # phases[:H] == the image-only render's phases.
        rng = np.random.default_rng(p.seed)
        phases = rng.uniform(0.0, 2.0 * np.pi, size=P)

    return freqs, amps, col_times, phases, duration
