"""Audio -> what the spectrogram shows, aligned back onto the encode grid.

Two outputs per render:

  * reconstruct(): a [P, C] linear-magnitude plane sampled from the display's
    own STFT at exactly the encode grid (partial frequencies x column times),
    least-squares gain-aligned to the original plane. This is the MACHINE
    comparison image -- metrics run original-vs-this.
  * human_view(): the display module's real rendered PNG (dB + colormap),
    i.e. literally what a person (or OCR) sees in the viewer.

Analysis-only: nothing here feeds back into the render.
"""

from __future__ import annotations

from dataclasses import replace

import numpy as np
from PIL import Image

from harmor.display.spectrogram import (
    SpectrogramParams,
    render,
    stft_magnitude,
)

from .preprocess import EncodedPlane


def _grid_sample(mag: np.ndarray, sr: int, p: SpectrogramParams,
                 freqs: np.ndarray, times: np.ndarray) -> np.ndarray:
    """Bilinear-sample an STFT magnitude matrix at (freq, time) grid points.

    mag is (n_bins, n_frames); frame i is centered at (i*hop + fft/2)/sr.
    Returns (len(freqs), len(times)).
    """
    n_bins, n_frames = mag.shape
    hop = max(1, p.fft_size // max(1, p.overlap))

    bin_hz = (sr / 2.0) / (n_bins - 1)
    fi = np.clip(freqs / bin_hz, 0.0, n_bins - 1)
    f_lo = np.floor(fi).astype(np.intp)
    f_hi = np.minimum(f_lo + 1, n_bins - 1)
    f_frac = (fi - f_lo)[:, None]

    frame_centers = (np.arange(n_frames) * hop + p.fft_size / 2.0) / sr
    if n_frames == 1:
        ti = np.zeros(len(times))
    else:
        dt = frame_centers[1] - frame_centers[0]
        ti = np.clip((times - frame_centers[0]) / dt, 0.0, n_frames - 1)
    t_lo = np.floor(ti).astype(np.intp)
    t_hi = np.minimum(t_lo + 1, n_frames - 1)
    t_frac = (ti - t_lo)[None, :]

    m00 = mag[np.ix_(f_lo, t_lo)]
    m01 = mag[np.ix_(f_lo, t_hi)]
    m10 = mag[np.ix_(f_hi, t_lo)]
    m11 = mag[np.ix_(f_hi, t_hi)]
    top = m00 * (1.0 - t_frac) + m01 * t_frac
    bot = m10 * (1.0 - t_frac) + m11 * t_frac
    return top * (1.0 - f_frac) + bot * f_frac


def reconstruct(audio: np.ndarray, sr: int, ep: EncodedPlane,
                spec: SpectrogramParams | None = None) -> np.ndarray:
    """Round-trip reconstruction: [P, C] linear plane on the encode grid.

    Gain: the render was peak-normalized (a global scalar), so the
    reconstruction is least-squares gain-aligned to the original plane before
    clipping to [0,1] -- metrics then measure SHAPE loss (blur, smear,
    vanished detail), not the arbitrary overall level.
    """
    spec = spec or SpectrogramParams()
    mag = stft_magnitude(audio, spec)
    recon = _grid_sample(mag, sr, spec, ep.freqs(), ep.col_times())

    orig = ep.plane
    denom = float((recon * recon).sum())
    if denom > 0:
        recon = recon * (float((orig * recon).sum()) / denom)
    return np.clip(recon, 0.0, 1.0)


def human_view(audio: np.ndarray, sr: int, ep: EncodedPlane,
               spec: SpectrogramParams | None = None,
               out_width: int | None = None,
               auto_view: bool = True) -> Image.Image:
    """The display module's real spectrogram PNG, cropped to the encoded band.

    Crops the Y view to [0, top-partial + a small margin] so the document
    fills the canvas the way it would when a user zooms to it; the crop is a
    display window (SpectrogramParams.f_view_max), not a data change.
    auto_view=False keeps spec's own f_view_min/f_view_max instead (manual
    band -- the studio's Hz-view override).
    """
    spec = spec or SpectrogramParams()
    P, C = ep.plane.shape
    if auto_view:
        top_hz = float(ep.freqs()[-1])
        view = replace(spec, f_view_min=0.0, f_view_max=top_hz * 1.05)
    else:
        view = spec
    w = out_width or max(C, 256)
    return render(audio, sr, view, out_size=(w, P))
