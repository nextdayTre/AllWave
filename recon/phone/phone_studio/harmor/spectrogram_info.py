"""Introspection: how an image's pixel dimensions map onto the spectrogram.

PURE REPORTING -- nothing here feeds the render path. It exists so that, for any
input size, you can see the frequency range and time span the synth will
produce *before* (or alongside) rendering. This matters most for folders of
video frames whose dimensions may vary: height drives the partial count and the
top frequency, width drives the duration.

This module mirrors two pieces of the actual pipeline and must stay in lockstep
with them (a parity test in verify_engine.py guards this):

  * the vertical mapping in image_synth.image_to_partials
        P = min(height, max_partials);  partial k -> k * f0 / DIV
        (1:1 pixel->partial; DIV = the freq-mode divisor, Hz mode = 4)
  * the Nyquist handling in engine.render_additive
        a partial sounds only if 0 < f < SR * nyquist_ratio

If either of those changes, update this module and the parity test.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from PIL import Image

from .engine import FADE_BAND_HZ, NYQUIST_CEILING_RATIO
from .image_synth import ImageSynthParams, partial_divisor


@dataclass
class SpectrogramInfo:
    """The dims -> spectrogram correlation for one image, derived, not rendered."""

    width: int                  # raw image width  (px) = time axis
    height: int                 # raw image height (px) = partial axis
    partials: int               # P actually synthesized = min(height, max_partials)
    downsampled: bool           # height > max_partials -> resampled down, detail lost
    f0: float                   # musical fundamental in Hz (the played note)

    min_hz: float               # partial 1 (bottom row) = f0 / DIV
    max_hz_nominal: float       # top partial P, ignoring the Nyquist ceiling
    max_hz_audible: float       # highest partial that actually sounds (< ceiling)
    ceiling_hz: float           # SR * nyquist_ratio; partials at/above are silent
    partials_above_ceiling: int # count silenced by the ceiling
    partials_in_fade_band: int  # audible but attenuated near the ceiling
    hz_per_row: float           # one pixel row up == +f0/DIV Hz (the partial step)

    seconds_per_col: float      # one pixel column == this many seconds
    duration: float             # render length after speed + max_duration cap
    duration_uncapped: float    # what it would be without max_duration
    truncated: bool             # duration_uncapped > max_duration (frames cut off)


def spectrogram_info(
    width: int,
    height: int,
    p: ImageSynthParams,
    sr: int = 44100,
    nyquist_ratio: float = NYQUIST_CEILING_RATIO,
    fade_band_hz: float = FADE_BAND_HZ,
) -> SpectrogramInfo:
    """Derive the spectrogram mapping from raw pixel dimensions + params.

    Pure arithmetic; reads no pixels. `width`/`height` are the raw image size.
    """
    f0 = float(p.f0)
    step = f0 / partial_divisor(p)   # per-partial frequency: freq[k] = k * step

    # Vertical: 1:1 pixel->partial, capped at max_partials (mirrors image_to_partials).
    partials = min(int(height), int(p.max_partials))
    downsampled = int(height) > int(p.max_partials)

    min_hz = step
    max_hz_nominal = partials * step

    ceiling_hz = sr * nyquist_ratio
    # engine sounds a partial only when 0 < f < ceiling (strict).
    if step > 0.0:
        k_audible = int(np.floor((ceiling_hz - 1e-9) / step))
        k_audible = max(0, min(partials, k_audible))
        # fade band: audible partials with f > ceiling - fade_band_hz.
        k_below_fade = int(np.floor((ceiling_hz - fade_band_hz) / step))
        k_below_fade = max(0, min(partials, k_below_fade))
        partials_in_fade_band = max(0, k_audible - k_below_fade)
    else:
        k_audible = 0
        partials_in_fade_band = 0
    max_hz_audible = k_audible * step
    partials_above_ceiling = partials - k_audible

    # Horizontal: same effective rate as image_to_partials (guard speed<=0).
    pps_eff = p.pixels_per_second * abs(p.speed)
    if pps_eff <= 0:
        pps_eff = p.pixels_per_second
    seconds_per_col = 1.0 / pps_eff
    duration_uncapped = int(width) / pps_eff
    duration = min(duration_uncapped, p.max_duration)
    truncated = duration_uncapped > p.max_duration

    return SpectrogramInfo(
        width=int(width),
        height=int(height),
        partials=partials,
        downsampled=downsampled,
        f0=f0,
        min_hz=min_hz,
        max_hz_nominal=max_hz_nominal,
        max_hz_audible=max_hz_audible,
        ceiling_hz=ceiling_hz,
        partials_above_ceiling=partials_above_ceiling,
        partials_in_fade_band=partials_in_fade_band,
        hz_per_row=step,
        seconds_per_col=seconds_per_col,
        duration=duration,
        duration_uncapped=duration_uncapped,
        truncated=truncated,
    )


def image_dimensions(path: str) -> tuple[int, int]:
    """(width, height) in px, reading only the header -- no pixel decode."""
    with Image.open(path) as img:
        return int(img.width), int(img.height)


def info_for_path(
    path: str,
    p: ImageSynthParams,
    sr: int = 44100,
    nyquist_ratio: float = NYQUIST_CEILING_RATIO,
    fade_band_hz: float = FADE_BAND_HZ,
) -> SpectrogramInfo:
    """spectrogram_info() for an image on disk (size-only read; cheap)."""
    w, h = image_dimensions(path)
    return spectrogram_info(w, h, p, sr, nyquist_ratio, fade_band_hz)
