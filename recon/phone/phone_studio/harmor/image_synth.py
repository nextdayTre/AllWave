"""Image -> partial data, the Harmor "image is the spectrogram" mapping.

Reconciled_Spec.md sec 5:
  * grayscale via BT.601 luma (PIL convert('L') matches this exactly)
  * vertical axis: BOTTOM row = partial 1, going up; an image shorter than the
    partial cap uses only the lowest rows (upper partials silent); taller images
    are downsampled to the cap.
  * horizontal axis: column c -> time c / (pixels_per_second * speed)
  * gain plane: brightness -> partial amplitude, LINEAR (no Brownian 1/k; that
    calibration belongs to the timbre generator, not the image path). Confirmed
    by the Image-Line manual: raw image "black = no partial, white = 100%".
  * vertical axis: 1:1 pixel -> partial (manual [FACT]: 516 px -> partials 1..516,
    bottom row = partial 1; shorter images fill from the bottom up). Partial
    frequency = k * f0 / DIV, where DIV is a per-mode divisor (a fixed
    transposition). See FREQ_MODE_DIV / Harmor_Control_Map.md sec E1b.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from PIL import Image

PIXELS_PER_SECOND = 174.0   # [GUESS] base time resolution -- tunable
MAX_PARTIALS = 516          # [FACT] Harmor has 516 partials (manual)

# Harmor's IMG "freq" dropdown sets how image height maps to partial FREQUENCY.
# The pixel->partial index is 1:1 (manual [FACT]); this dict sets the per-partial
# divisor DIV in freq[k] = k * f0 / DIV -- a fixed transposition of the whole
# image (equivalently: the image spans max_partials/DIV "musical" partials).
#
# DIV is PATCH STATE, not a Harmor constant [FACT, 2026-07-02]: the default patch
# measured DIV=4 in Hz mode, but Image-Line's own "Pixel-to-Freq" preset measured
# DIV=1.0000 exactly (pixel k -> harmonic k at the played pitch -- hence its
# name). The law freq[k] = k*f0/DIV holds in every capture; presets choose DIV
# (which UI control stores it is open -- Control_Map E8). Values below are the
# DEFAULT-PATCH divisors; use ImageSynthParams.freq_divisor to match a preset.
#
# Measured from 32-bit renders of wildnice-516.png (981x516) at FL notes
# C2/C3/C4, 0.1% over 3 octaves (Control_Map sec E1b); re-anchored 2026-07-02
# after the FL note-naming discovery (FL "C2" = 32.703 Hz, so the old DIV=8
# verdict became DIV=4). Oct mode is a NARROWER LINEAR grid, not logarithmic
# (E3, measured 2026-07-02 on Pixel-to-Freq: hz/oct spacing ratio = 1.304).
FREQ_MODE_DIV = {
    "hz": 4.0,       # [FACT] default patch; Pixel-to-Freq preset = 1.0
    "oct": 5.22,     # [RECON] 4.0 x measured 1.304 hz/oct ratio (ratio [FACT], E3)
    "wide_hz": 2.0,  # [GUESS] ~2x wider than hz; re-measure (E4)
}


@dataclass
class ImageSynthParams:
    f0: float = 65.41                 # fundamental Hz (default ~C2)
    speed: float = 1.0                # playback rate multiplier (>0)
    pixels_per_second: float = PIXELS_PER_SECOND
    level: float = 1.0                # gain-plane multiplier
    max_partials: int = MAX_PARTIALS  # hard ceiling (Harmor = 516)
    freq_mode: str = "hz"             # "hz" | "oct" | "wide_hz" (measured-exact: hz)
    freq_divisor: float | None = None # override the mode's divisor directly
    phase_mode: str = "random"        # "random" or "zero"
    seed: int = 0
    reverse: bool = False             # traverse image right-to-left
    max_duration: float = 30.0        # safety cap (seconds)


def partial_divisor(p: "ImageSynthParams") -> float:
    """The per-partial frequency divisor: freq[k] = k * f0 / divisor.

    Replaces the old resample-to-N-partials "span" model, which discarded partials
    to fake the right span. The image maps 1:1 pixel->partial (bottom row = partial
    1); this divisor is where that partial stack lands in frequency (Hz mode = 4,
    i.e. two octaves below the naive k*f0). Image-height independent.
    """
    d = p.freq_divisor if p.freq_divisor else FREQ_MODE_DIV.get(p.freq_mode, FREQ_MODE_DIV["hz"])
    return float(d) if d and d > 0 else FREQ_MODE_DIV["hz"]


def load_gray(path: str) -> np.ndarray:
    """Load image -> float array [H, W] in [0, 1], BT.601 grayscale."""
    img = Image.open(path).convert("L")  # BT.601 luma
    return np.asarray(img, dtype=np.float64) / 255.0


def _resample_height(gray: np.ndarray, target_h: int) -> np.ndarray:
    """Downsample (bilinear) only when taller than the cap; never stretch up."""
    h = gray.shape[0]
    if h <= target_h:
        return gray
    img = Image.fromarray((np.clip(gray, 0, 1) * 255.0).astype(np.uint8))
    img = img.resize((gray.shape[1], target_h), Image.BILINEAR)
    return np.asarray(img, dtype=np.float64) / 255.0


def image_to_partials(path: str, p: ImageSynthParams):
    """Return (freqs[P], amps[P, C], col_times[C], phases[P], duration)."""
    gray = load_gray(path)                          # [H, W], row 0 = top
    gray = _resample_height(gray, p.max_partials)   # 1:1 pixel->partial; cap at 516
    H, W = gray.shape

    if p.reverse:
        gray = gray[:, ::-1]

    # Bottom row -> partial 1: flip so index 0 = partial 1.
    amps = np.flipud(gray) * p.level             # [P, C], P = H
    P = H

    k = np.arange(1, P + 1, dtype=np.float64)
    freqs = k * p.f0 / partial_divisor(p)        # freq[k] = k*f0/DIV (Hz mode: /4)

    pps_eff = p.pixels_per_second * abs(p.speed)
    if pps_eff <= 0:
        pps_eff = p.pixels_per_second
    col_times = np.arange(W, dtype=np.float64) / pps_eff
    duration = min(W / pps_eff, p.max_duration)

    if p.phase_mode == "zero":
        phases = np.zeros(P, dtype=np.float64)
    else:
        rng = np.random.default_rng(p.seed)
        phases = rng.uniform(0.0, 2.0 * np.pi, size=P)

    return freqs, amps, col_times, phases, duration
