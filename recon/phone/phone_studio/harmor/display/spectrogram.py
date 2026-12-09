"""STFT spectrogram -> RGB image (the display's primary spectrogram source).

Display_Spec.md sec 2 (PRIMARY/STFT) + sec 4 (defaults). This is an *analysis*
view of arbitrary audio -- not the near-zero-BER model-domain mirror (that is a
later optional mode). numpy.fft + Pillow only.

Pipeline:  frames -> Hann window -> rfft -> magnitude -> dBFS -> [low,high]->[0,1]
           -> colormap LUT -> flip (low freq at bottom) -> Lanczos upscale.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, replace

import numpy as np
from PIL import Image

from . import colormaps

AMP_FLOOR = 1e-15  # -300 dBFS; prevents log(0)


@dataclass
class SpectrogramParams:
    fft_size: int = 1024              # RX11 default
    overlap: int = 4                  # hop = fft_size // overlap (75%); [GUESS] for smooth look
    window: str = "hann"
    amp_low_db: float = -120.0        # maps to colormap bottom
    amp_high_db: float = 10.0         # maps to colormap top
    gate_db: float = -120.0           # display gate: pixels below this dBFS -> black
    colormap: str = colormaps.DEFAULT
    freq_scale: str = "linear"        # "linear" | "log" (log spaces f_min..Nyquist)
    f_min: float = 20.0               # lowest visible freq in log mode (Hz)
    f_view_min: float = 0.0           # Y-axis view window low edge (Hz); 0 = DC/f_min
    f_view_max: float = 0.0           # Y-axis view window high edge (Hz); 0 = Nyquist


def auto_zoom_params(base: SpectrogramParams, window_samples: int,
                     plot_w: int) -> SpectrogramParams:
    """High-res FFT/overlap for a short zoom window, inheriting display prefs.

    When the visible time span shrinks we get a time budget to spend: a big FFT
    buys frequency detail (esp. for low-freq content under a log axis) and dense
    overlap keeps time smooth. The smearing a big FFT would normally cost is
    invisible because a 1-second window's content is ~static. Only fft_size and
    overlap change; window/colormap/gate/amp range/freq_scale carry over from
    `base`. This re-analyzes the same samples -- it does not alter the file.
    """
    n = max(256, int(window_samples))
    # Largest power-of-2 FFT that leaves several frames in the window, capped.
    fft = 1 << int(math.floor(math.log2(max(256, n // 4))))
    fft = int(min(8192, max(1024, fft)))
    fft = min(fft, 1 << int(math.floor(math.log2(n))))   # never exceed the slice
    # Overlap to land ~4 px per frame across the canvas (smooth time).
    target_frames = max(64, plot_w // 4)
    hop = max(1, n // target_frames)
    overlap = int(min(64, max(4, fft // hop)))
    return replace(base, fft_size=fft, overlap=overlap)


def _window(name: str, n: int) -> np.ndarray:
    if name == "hann":
        return np.hanning(n)
    if name == "hamming":
        return np.hamming(n)
    if name == "blackman":
        return np.blackman(n)
    if name == "rectangular":
        return np.ones(n)
    raise ValueError(f"unknown window {name!r}")


def stft_magnitude(samples: np.ndarray, p: SpectrogramParams) -> np.ndarray:
    """Return magnitude matrix (n_bins, n_frames), bin 0 = DC .. bin -1 = Nyquist.

    Magnitude is normalized so a full-scale sine peaks near 0 dBFS after the dB
    step (peak bin magnitude of a sine A is A*sum(w)/2).
    """
    n = int(p.fft_size)
    hop = max(1, n // max(1, p.overlap))
    w = _window(p.window, n)
    x = np.asarray(samples, dtype=np.float64)
    if len(x) < n:
        x = np.pad(x, (0, n - len(x)))
    n_frames = 1 + (len(x) - n) // hop
    if n_frames < 1:
        n_frames = 1
    # Framed view (n_frames, n) then windowed rfft along axis 1.
    idx = np.arange(n)[None, :] + hop * np.arange(n_frames)[:, None]
    idx = np.clip(idx, 0, len(x) - 1)
    frames = x[idx] * w[None, :]
    spec = np.fft.rfft(frames, axis=1)              # (n_frames, n_bins)
    mag = np.abs(spec).T                            # (n_bins, n_frames)
    return mag / (np.sum(w) / 2.0 + 1e-300)


def log_freq_axis(sr: int, p: SpectrogramParams, out_h: int) -> np.ndarray:
    """Frequencies (Hz) for each output row, index 0 = f_min .. last = Nyquist.

    The single source of truth for the log-Y mapping f = f_min*(f_max/f_min)^t
    (rustguiref.md sec 2). Both the image resampler and the Hz ruler read this so
    they can never disagree about where a frequency sits.
    """
    f_max = sr / 2.0
    f_min = max(1e-6, min(p.f_min, f_max * 0.999))
    t = np.linspace(0.0, 1.0, out_h)
    return f_min * (f_max / f_min) ** t


def view_bounds(sr: int, p: SpectrogramParams) -> tuple[float, float]:
    """Visible Y-axis frequency window (f_lo, f_hi) in Hz, clamped to valid range.

    Defaults (f_view_min/max == 0) give the full band: 0 Hz (or f_min in log) up
    to Nyquist. Set f_view_max=4500 to display only 0..4.5 kHz stretched to the
    full canvas height -- a display crop, not a change to the samples.
    """
    nyq = sr / 2.0
    f_hi = nyq if p.f_view_max <= 0 else min(p.f_view_max, nyq)
    f_lo = max(0.0, p.f_view_min)
    if p.freq_scale == "log":
        f_lo = max(f_lo, p.f_min)                  # log axis needs a positive floor
    if f_hi <= f_lo:                               # degenerate window -> full range
        f_lo, f_hi = (p.f_min if p.freq_scale == "log" else 0.0), nyq
    return f_lo, f_hi


def view_freq_axis(sr: int, p: SpectrogramParams, out_h: int) -> np.ndarray:
    """Frequency (Hz) for each output row of the visible window, index 0 = low.

    Linear or log spacing across [f_lo, f_hi] from view_bounds(). The single
    source of truth for where the plot puts each frequency -- the Hz ruler reads
    the same bounds so handles and content always agree.
    """
    f_lo, f_hi = view_bounds(sr, p)
    t = np.linspace(0.0, 1.0, out_h)
    if p.freq_scale == "log":
        return f_lo * (f_hi / f_lo) ** t
    return f_lo + t * (f_hi - f_lo)


def _freq_resample(mag: np.ndarray, sr: int, freqs: np.ndarray) -> np.ndarray:
    """Remap a linear-bin magnitude matrix onto an arbitrary frequency axis.

    `freqs` is the Hz wanted at each output row (index 0 = low). Each row
    interpolates the linear bin at its frequency (no bin-averaging) -- cheap and
    matches the reference; where many bins fall in one row (high freq, or a wide
    view window), narrow peaks may thin out. Returns (len(freqs), n_frames).
    """
    n_bins = mag.shape[0]
    bin_hz = (sr / 2.0) / (n_bins - 1)             # freq of linear bin i = i*bin_hz
    idx = np.clip(freqs / bin_hz, 0.0, n_bins - 1)
    lo = np.floor(idx).astype(np.intp)
    hi = np.clip(lo + 1, 0, n_bins - 1)
    frac = (idx - lo)[:, None]
    return mag[lo] * (1.0 - frac) + mag[hi] * frac


def magnitude_to_norm(mag: np.ndarray, p: SpectrogramParams) -> np.ndarray:
    """dBFS, clip/scale [amp_low, amp_high] -> [0, 1], then apply the display gate.

    The gate is a hard visibility floor: any pixel quieter than `gate_db` is
    forced to 0 (black), while pixels above it keep their normal color mapping
    (it does NOT rescale the colors of what passes). gate_db == amp_low_db = open.
    """
    db = 20.0 * np.log10(np.maximum(mag, AMP_FLOOR))
    rng = max(1e-9, p.amp_high_db - p.amp_low_db)
    norm = np.clip((db - p.amp_low_db) / rng, 0.0, 1.0)
    if p.gate_db > p.amp_low_db:
        norm = np.where(db < p.gate_db, 0.0, norm)
    return norm


def colorize(
    mag: np.ndarray,
    p: SpectrogramParams,
    out_size: tuple[int, int] | None = None,
    sr: int = 44100,
) -> Image.Image:
    """Magnitude matrix -> RGB image (low freq at bottom). No STFT recompute.

    Split from render() so the viewer can re-color instantly on colormap/gate/
    amplitude-range changes without re-running the transform. In log mode the
    frequency axis is remapped (needs `sr` and `out_size` height); the linear
    path is unchanged.
    """
    nyq = sr / 2.0
    windowed = p.f_view_min > 0 or (0 < p.f_view_max < nyq * 0.999)
    if out_size is not None and (p.freq_scale == "log" or windowed):
        out_w, out_h = out_size
        freqs = view_freq_axis(sr, p, out_h)          # [f_lo..f_hi], linear or log
        mag = _freq_resample(mag, sr, freqs)          # (out_h, n_frames), 0=low
        norm = magnitude_to_norm(mag, p)
        rgb = np.flipud(colormaps.apply(norm, p.colormap))   # row 0 -> top = high
        img = Image.fromarray(rgb, mode="RGB")
        return img.resize((out_w, out_h), Image.LANCZOS)     # width only; height set

    norm = magnitude_to_norm(mag, p)            # (n_bins, n_frames), 0=low freq
    rgb = colormaps.apply(norm, p.colormap)     # (n_bins, n_frames, 3) uint8
    rgb = np.flipud(rgb)                         # row 0 -> top = high freq
    img = Image.fromarray(rgb, mode="RGB")
    if out_size is not None:
        img = img.resize(out_size, Image.LANCZOS)
    return img


def render(
    samples: np.ndarray,
    sr: int,
    p: SpectrogramParams | None = None,
    out_size: tuple[int, int] | None = None,
) -> Image.Image:
    """Render audio to an RGB spectrogram image (low frequency at the bottom).

    out_size = (width, height) in pixels; None keeps the native grid.
    """
    p = p or SpectrogramParams()
    return colorize(stft_magnitude(samples, p), p, out_size, sr)
