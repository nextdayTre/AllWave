"""PCM -> waveform RGB image (zero-centered peak envelope), Wave-Candy style.

For each output pixel column we take the min/max of the samples falling in that
column and draw a vertical span, giving the familiar filled-envelope look. Blue
on black to match the reference. numpy + Pillow only.
"""

from __future__ import annotations

import numpy as np
from PIL import Image

WAVE_RGB = (60, 140, 255)   # blue, like the reference waveform
BG_RGB = (0, 0, 0)


def render(samples: np.ndarray, width: int, height: int) -> Image.Image:
    """Render `samples` to a (width x height) RGB waveform image, centered."""
    x = np.asarray(samples, dtype=np.float64)
    img = np.zeros((height, width, 3), dtype=np.uint8)
    img[:, :] = BG_RGB
    if x.size == 0:
        return Image.fromarray(img, "RGB")

    peak = float(np.max(np.abs(x))) or 1.0
    mid = (height - 1) / 2.0
    # Column -> sample-range bucket (vectorized min/max per column).
    edges = np.linspace(0, x.size, width + 1).astype(np.int64)
    for col in range(width):
        a, b = edges[col], edges[col + 1]
        if b <= a:
            b = min(a + 1, x.size)
        seg = x[a:b]
        lo, hi = seg.min(), seg.max()
        y_hi = int(round(mid - (hi / peak) * mid))
        y_lo = int(round(mid - (lo / peak) * mid))
        y0, y1 = max(0, min(y_hi, y_lo)), min(height - 1, max(y_hi, y_lo))
        img[y0:y1 + 1, col] = WAVE_RGB
    return Image.fromarray(img, "RGB")
