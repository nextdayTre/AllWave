"""Document/screenshot -> encoder-ready gain plane.

The audio channel wants the opposite of a document: sparse bright strokes on
black (each bright pixel is a sounding partial; a white page is 516 partials at
full blast). So preprocessing is polarity + contrast shaping + grid fit:

  1. grayscale        PIL convert("L") -- same BT.601 luma as the engine.
  2. polarity         auto-invert when the page is mostly bright (dark-on-white
                      text becomes bright-on-black strokes).
  3. contrast         percentile stretch to [0,1]; optional gamma; optional
                      soft binarize (text survives the dB colormap best when
                      near-binary -- faint gray costs dynamic range and reads
                      as noise in the spectrogram).
  4. grid fit         height -> `rows` partials (LANCZOS -- preserves strokes
                      better than bilinear), width -> columns (time).

Output is an EncodedPlane: the [P, C] gain plane (row 0 = partial 1 = bottom
of the image) plus the encode parameters that define its audio geometry.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field

import numpy as np
from PIL import Image

MAX_ROWS = 516   # the engine's partial cap (Harmor: 516)


@dataclass
class EncodeParams:
    """Audio-geometry + shaping knobs for one encode."""
    f0: float = 65.41            # fundamental (Hz)
    freq_div: float = 4.0        # freq[k] = k*f0/div; hz-per-row = f0/div
    pps: float = 174.0           # columns per second
    rows: int = MAX_ROWS         # target partial rows P (<= 516)
    level: float = 1.0           # gain-plane multiplier
    seed: int = 0                # phase seed
    phase_mode: str = "random"   # "random" | "zero"
    invert: str = "auto"         # "auto" | "on" | "off"
    invert_threshold: float = 0.5  # auto-invert when mean luma exceeds this
    stretch: bool = True         # percentile contrast stretch to [0,1]
    stretch_lo: float = 1.0      # low percentile
    stretch_hi: float = 99.0     # high percentile
    gamma: float = 1.0           # applied after stretch (1 = off)
    binarize: float = 0.0        # 0 = off; else soft threshold in (0,1)
    binarize_width: float = 0.1  # smoothstep width around the threshold

    @property
    def hz_per_row(self) -> float:
        return self.f0 / self.freq_div

    @property
    def bandwidth_hz(self) -> float:
        """Occupied band: partial 1 .. partial `rows`."""
        return self.rows * self.hz_per_row


@dataclass
class EncodedPlane:
    """The encoder's output: a gain plane + the geometry that gives it sound."""
    plane: np.ndarray            # [P, C] float in [0,1]; row 0 = partial 1
    params: EncodeParams
    source_path: str = ""
    source_size: tuple[int, int] = (0, 0)   # (W, H) of the input image
    inverted: bool = False

    @property
    def duration(self) -> float:
        return self.plane.shape[1] / self.params.pps

    @property
    def density_px_per_s(self) -> float:
        """Encoded pixels per second of audio -- the data-rate axis."""
        return self.params.pps * self.plane.shape[0]

    def freqs(self) -> np.ndarray:
        P = self.plane.shape[0]
        k = np.arange(1, P + 1, dtype=np.float64)
        return k * self.params.f0 / self.params.freq_div

    def col_times(self) -> np.ndarray:
        C = self.plane.shape[1]
        return np.arange(C, dtype=np.float64) / self.params.pps


def _smoothstep(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3.0 - 2.0 * x)


def shape_gray(gray: np.ndarray, p: EncodeParams) -> tuple[np.ndarray, bool]:
    """Polarity + contrast shaping on a [0,1] grayscale array. Returns (g, inverted)."""
    g = np.asarray(gray, dtype=np.float64)

    inverted = False
    if p.invert == "on" or (p.invert == "auto" and float(g.mean()) > p.invert_threshold):
        g = 1.0 - g
        inverted = True

    if p.stretch:
        lo = float(np.percentile(g, p.stretch_lo))
        hi = float(np.percentile(g, p.stretch_hi))
        if hi - lo > 1e-9:
            g = np.clip((g - lo) / (hi - lo), 0.0, 1.0)

    if p.gamma != 1.0 and p.gamma > 0:
        g = np.power(g, p.gamma)

    if 0.0 < p.binarize < 1.0:
        w = max(1e-6, p.binarize_width)
        g = _smoothstep((g - (p.binarize - w / 2.0)) / w)

    return g, inverted


def preprocess(path: str, p: EncodeParams | None = None) -> EncodedPlane:
    """Image file -> EncodedPlane ready for pipeline.synth.synthesize()."""
    p = p or EncodeParams()
    img = Image.open(path).convert("L")
    W, H = img.size

    g = np.asarray(img, dtype=np.float64) / 255.0     # [H, W], row 0 = top
    g, inverted = shape_gray(g, p)

    rows = int(min(max(1, p.rows), MAX_ROWS))
    if H != rows:
        im = Image.fromarray((np.clip(g, 0, 1) * 255.0).astype(np.uint8))
        im = im.resize((W, rows), Image.LANCZOS)      # height only; width = time
        g = np.asarray(im, dtype=np.float64) / 255.0

    plane = np.flipud(g)                              # row 0 = bottom = partial 1
    return EncodedPlane(
        plane=np.ascontiguousarray(plane),
        params=p,
        source_path=os.path.abspath(path),
        source_size=(W, H),
        inverted=inverted,
    )


def plane_from_array(gray: np.ndarray, p: EncodeParams | None = None) -> EncodedPlane:
    """EncodedPlane from an in-memory [0,1] grayscale array (row 0 = top).

    Same shaping + grid fit as preprocess(); for synthetic test cards and
    programmatic sources (no file needed).
    """
    p = p or EncodeParams()
    g, inverted = shape_gray(gray, p)
    H, W = g.shape
    rows = int(min(max(1, p.rows), MAX_ROWS))
    if H != rows:
        im = Image.fromarray((np.clip(g, 0, 1) * 255.0).astype(np.uint8))
        im = im.resize((W, rows), Image.LANCZOS)
        g = np.asarray(im, dtype=np.float64) / 255.0
    return EncodedPlane(
        plane=np.ascontiguousarray(np.flipud(g)),
        params=p,
        source_size=(W, H),
        inverted=inverted,
    )
