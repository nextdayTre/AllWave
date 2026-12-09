"""Colormaps as 256-entry RGB LUTs, hand-rolled (no matplotlib dependency).

A LUT maps a normalized value in [0, 1] (quiet -> loud) to an RGB triple. Built
from a few control points by linear interpolation. Names mirror the RX11
reference ("green and white", a full multicolor "color" map); black background =
silence at value 0.
"""

from __future__ import annotations

import numpy as np

LUT_SIZE = 256


def _lut_from_points(points: list[tuple[float, tuple[int, int, int]]]) -> np.ndarray:
    """Build a (256, 3) uint8 LUT from (position, (r,g,b)) control points.

    `points` positions are in [0, 1], ascending; endpoints 0 and 1 required.
    """
    xs = np.array([p for p, _ in points], dtype=np.float64)
    cols = np.array([c for _, c in points], dtype=np.float64)  # (K, 3)
    grid = np.linspace(0.0, 1.0, LUT_SIZE)
    lut = np.empty((LUT_SIZE, 3), dtype=np.float64)
    for ch in range(3):
        lut[:, ch] = np.interp(grid, xs, cols[:, ch])
    return np.clip(np.round(lut), 0, 255).astype(np.uint8)


# Quiet -> loud. Black floor so silence reads as the background.
_DEFS: dict[str, list[tuple[float, tuple[int, int, int]]]] = {
    # RX11 "Green and white": black -> green -> white.
    "green_and_white": [
        (0.00, (0, 0, 0)),
        (0.45, (0, 110, 30)),
        (0.75, (60, 220, 60)),
        (1.00, (255, 255, 255)),
    ],
    # Full multicolor, like the RX spectrogram in the reference screenshot:
    # black -> magenta/purple -> blue -> cyan -> green -> yellow -> red -> white.
    "color": [
        (0.00, (0, 0, 0)),
        (0.12, (40, 0, 70)),
        (0.25, (140, 0, 160)),
        (0.38, (40, 40, 220)),
        (0.50, (0, 170, 220)),
        (0.62, (0, 200, 90)),
        (0.74, (210, 220, 0)),
        (0.86, (240, 90, 0)),
        (0.95, (240, 40, 40)),
        (1.00, (255, 255, 255)),
    ],
    # Plain grayscale for amplitude reading.
    "gray": [
        (0.00, (0, 0, 0)),
        (1.00, (255, 255, 255)),
    ],
    # Perceptual maps (matplotlib anchors, hand-rolled). A black floor at 0 keeps
    # silence reading as the canvas background, like our other maps; the true
    # map starts just above so loud content still spans the full color ramp.
    "viridis": [
        (0.00, (0, 0, 0)),
        (0.04, (68, 1, 84)),
        (0.28, (59, 82, 139)),
        (0.52, (33, 145, 140)),
        (0.76, (94, 201, 98)),
        (1.00, (253, 231, 37)),
    ],
    "inferno": [
        (0.00, (0, 0, 0)),
        (0.04, (0, 0, 4)),
        (0.28, (87, 16, 110)),
        (0.52, (188, 55, 84)),
        (0.76, (249, 142, 9)),
        (1.00, (252, 255, 164)),
    ],
    "magma": [
        (0.00, (0, 0, 0)),
        (0.04, (0, 0, 4)),
        (0.28, (80, 18, 123)),
        (0.52, (182, 54, 121)),
        (0.76, (251, 136, 97)),
        (1.00, (252, 253, 191)),
    ],
}

_LUTS: dict[str, np.ndarray] = {name: _lut_from_points(pts) for name, pts in _DEFS.items()}

DEFAULT = "color"


def available() -> list[str]:
    return list(_LUTS.keys())


def get_lut(name: str = DEFAULT) -> np.ndarray:
    """Return the (256, 3) uint8 LUT for `name`."""
    if name not in _LUTS:
        raise ValueError(f"unknown colormap {name!r}; have {available()}")
    return _LUTS[name]


def apply(norm: np.ndarray, name: str = DEFAULT) -> np.ndarray:
    """Map a [0,1] float array to RGB via the named LUT. Returns uint8 (..., 3)."""
    lut = get_lut(name)
    idx = np.clip(np.round(norm * (LUT_SIZE - 1)), 0, LUT_SIZE - 1).astype(np.intp)
    return lut[idx]
