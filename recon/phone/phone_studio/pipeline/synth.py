"""EncodedPlane -> audio samples, straight through the additive core.

Calls harmor.engine.render_additive directly with the plane's own grid --
the encoder is free (boundary rule), so it does not route through the
Harmor-faithful image loader; but the SOUND still comes from the same
faithful additive core the clone uses.
"""

from __future__ import annotations

import numpy as np

from harmor.engine import normalize_peak, render_additive
from harmor.wavio import write_wav_mono

from .preprocess import EncodedPlane


def synthesize(ep: EncodedPlane, sr: int = 44100, peak: float = 0.89,
               max_duration: float = 120.0) -> np.ndarray:
    """Render the plane to peak-normalized float samples at `sr`."""
    p = ep.params
    duration = min(ep.duration, max_duration)

    if p.phase_mode == "zero":
        phases = np.zeros(ep.plane.shape[0], dtype=np.float64)
    else:
        rng = np.random.default_rng(p.seed)
        phases = rng.uniform(0.0, 2.0 * np.pi, size=ep.plane.shape[0])

    audio = render_additive(
        ep.freqs(), ep.plane * p.level, ep.col_times(), sr, duration, phases)
    return normalize_peak(audio, target=peak)


def synthesize_to_wav(ep: EncodedPlane, out_path: str, sr: int = 44100,
                      peak: float = 0.89, max_duration: float = 120.0) -> np.ndarray:
    """synthesize() + 16-bit mono WAV write. Returns the samples."""
    audio = synthesize(ep, sr=sr, peak=peak, max_duration=max_duration)
    write_wav_mono(out_path, audio, sr)
    return audio
