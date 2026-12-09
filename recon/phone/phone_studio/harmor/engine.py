"""Additive synthesis core (offline, direct summation).

This is the minimal engine that serves the image-to-synthesis pipeline. It
renders a bank of partials, each with a fixed frequency and a time-varying
amplitude envelope, by direct summation of sines:

    out(t) = sum_p  env_p(t) * sin(2*pi*f_p*t + phase_p)

Direct summation is used (rather than the IFFT/overlap-add deposit reserved
for the eventual real-time engine) because offline it is both simpler and
free of deposit-kernel coloration -- giving the cleanest reference output.

Phase continuity / time-varying frequency (pitch plane, vibrato) is a Phase B
concern; v1 frequencies are static per partial.
"""

from __future__ import annotations

import numpy as np

# [GUESS] constants from Reconciled_Spec.md sec 6 -- tunable, not laws.
NYQUIST_CEILING_RATIO = 0.40   # ceiling = ratio * sample_rate
FADE_BAND_HZ = 800.0           # taper width just below the ceiling
AMP_FLOOR = 1e-4               # skip partials quieter than this everywhere


def render_additive(
    freqs: np.ndarray,
    amps: np.ndarray,
    col_times: np.ndarray,
    sr: int,
    duration: float,
    phases: np.ndarray | None = None,
    nyquist_ratio: float = NYQUIST_CEILING_RATIO,
    fade_band_hz: float = FADE_BAND_HZ,
    amp_floor: float = AMP_FLOOR,
    fade_ms: float = 5.0,
) -> np.ndarray:
    """Render a partial bank to a mono float buffer.

    freqs:     (P,) frequency in Hz for each partial.
    amps:      (P, C) amplitude per partial at each control column.
    col_times: (C,) time in seconds of each control column (increasing).
    duration:  output length in seconds.
    phases:    (P,) initial phase in radians, or None for all-zero.
    Returns:   (N,) float64 samples (NOT normalized).
    """
    freqs = np.asarray(freqs, dtype=np.float64)
    amps = np.asarray(amps, dtype=np.float64)
    col_times = np.asarray(col_times, dtype=np.float64)

    n = int(round(duration * sr))
    if n <= 0:
        return np.zeros(0, dtype=np.float64)
    t = np.arange(n, dtype=np.float64) / sr
    out = np.zeros(n, dtype=np.float64)

    ceil = sr * nyquist_ratio
    P = len(freqs)
    for p in range(P):
        f = freqs[p]
        if f <= 0.0 or f >= ceil:
            continue
        env_col = amps[p]
        if env_col.max() < amp_floor:
            continue
        env = np.interp(t, col_times, env_col)
        # Nyquist fade band (avoids harshness/clicks near the ceiling)
        if f > ceil - fade_band_hz:
            env = env * ((ceil - f) / fade_band_hz)
        ph = 0.0 if phases is None else float(phases[p])
        out += env * np.sin(2.0 * np.pi * f * t + ph)

    _apply_edge_fades(out, sr, fade_ms)
    return out


def _apply_edge_fades(x: np.ndarray, sr: int, fade_ms: float) -> None:
    """Raised-cosine fade in/out, in place, to avoid boundary clicks."""
    f = int(sr * fade_ms / 1000.0)
    f = min(f, len(x) // 2)
    if f <= 0:
        return
    ramp = 0.5 - 0.5 * np.cos(np.linspace(0.0, np.pi, f))
    x[:f] *= ramp
    x[-f:] *= ramp[::-1]


def normalize_peak(x: np.ndarray, target: float = 0.89) -> np.ndarray:
    """Scale so the peak hits `target` (~ -1 dBFS). Silent input passes through."""
    peak = float(np.max(np.abs(x))) if len(x) else 0.0
    if peak <= 1e-12:
        return x
    return x * (target / peak)
