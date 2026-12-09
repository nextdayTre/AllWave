"""Timbre -> partial data, the Harmor base-oscillator harmonic profile.

The Timbre section produces the SAME intermediate representation as the image
gain plane -- a partial bank (freqs, amps, phases) that engine.render_additive
consumes unchanged. A Timbre is effectively a *one-column image*: a static
harmonic spectrum held for the note, where the image path is a 2D gain plane
over partial x time.

The one authoring difference (Harmor_Control_Map.md sec 4.1, manual [FACT]):

  * Image gain plane -> partial amplitude is LINEAR (black=0, white=100%).
  * Timbre harmonic-level envelope E[k] is pre-scaled to the Brownian spectrum
    (-6 dB/oct = 1/k), so a FLAT envelope additively synthesizes a **Saw**
    (a_k = E[k]/k: 1, 1/2, 1/3, ...). Filtering the even harmonics of a flat
    envelope yields a **Square** (odd harmonics only, still 1/k-scaled). These
    are Harmor's two default timbres.

Two timbres blend via MIX; both share one phase set per partial (manual: Timbre
1 & 2 share phase data to avoid phase-cancellation when mixed).

Frequency grid: partial k sits at freq[k] = k*f0/4 -- the SAME global grid the
image path uses, [FACT] measured 2026-07-01 from a bare-saw reference render,
re-anchored 2026-07-02 after discovering the capture's note name was an FL label
(FL "C2" = 32.703 Hz, one octave below scientific C2; see notes.py). The earlier
"true harmonics k*f0" guess and the interim "/8" verdict were both wrong. The
`freq_divisor` override lets you A/B a different grid (e.g. 1.0 for naive k*f0)
without a code change.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from harmor.image_synth import FREQ_MODE_DIV, MAX_PARTIALS

# The global partial grid: Harmor lays all 516 partials at freq[k] = k*f0/4, and
# BOTH the image path and the timbre ride it. Measured 2026-07-01 from a bare-saw
# reference render (Timbre 1 flat, no image): strong partials cleanly spaced
# 8.176 Hz (fit 0.003). Re-anchored 2026-07-02: the capture's "C2" was an FL
# label = MIDI 24 = 32.703 Hz, so 8.176 Hz = f0/4, not f0/8. This reuses the
# image path's Hz-mode divisor so there is ONE source of truth for the grid.
GLOBAL_GRID_DIVISOR = FREQ_MODE_DIV["hz"]   # 4.0 [FACT, re-anchored 2026-07-02]


@dataclass
class Timbre:
    """One harmonic-level envelope + its even-harmonic filter switch.

    envelope: E[k] control curve, any length (resampled to the partial count),
              values in [0, 1]; None => flat (=> saw after the Brownian prescale).
    even_filter: zero the even harmonics (flat envelope + this => square).
    name: label for CLI/preset provenance only.
    """
    envelope: np.ndarray | None = None
    even_filter: bool = False
    name: str = "custom"


# Harmor's two default timbres, expressed as (flat envelope + filter) presets.
# Both are flat E[k]=1; the Brownian prescale turns flat into saw, and the
# even-harmonic filter turns that saw into a square.
def named_timbre(name: str) -> Timbre:
    """Build one of the named presets: 'saw' | 'square' (Harmor's two defaults)."""
    key = name.strip().lower()
    if key == "saw":
        return Timbre(envelope=None, even_filter=False, name="saw")
    if key == "square":
        return Timbre(envelope=None, even_filter=True, name="square")
    raise ValueError(f"unknown timbre preset: {name!r} (try 'saw' or 'square')")


PRESETS = ("saw", "square")


@dataclass
class TimbreParams:
    f0: float = 65.41                 # fundamental Hz (default ~C2)
    max_partials: int = MAX_PARTIALS  # hard ceiling (Harmor = 516)
    mix: float = 0.0                  # 0 = timbre1 only, 1 = timbre2 only (crossfade)
    level: float = 1.0                # overall gain multiplier
    freq_divisor: float | None = None # freq[k] = k*f0/div; None => global /4 grid [FACT]
    phase_mode: str = "random"        # "random" (seeded) or "zero"
    seed: int = 0
    duration: float = 2.0             # held note length (seconds)


def _resolve_envelope(env: np.ndarray | None, P: int) -> np.ndarray:
    """E[k] as a length-P array; None => flat ones; any length => linear-resampled."""
    if env is None:
        return np.ones(P, dtype=np.float64)
    env = np.asarray(env, dtype=np.float64)
    if env.ndim != 1 or env.size == 0:
        raise ValueError("timbre envelope must be a non-empty 1-D array")
    if env.size == P:
        return env.copy()
    xp = np.linspace(0.0, 1.0, env.size)
    x = np.linspace(0.0, 1.0, P)
    return np.interp(x, xp, env)


def timbre_levels(t: Timbre, P: int) -> np.ndarray:
    """Per-partial amplitude a_k for one timbre: Brownian-prescaled E[k].

    a_k = E[k] / k  (flat E => 1/k => saw); even harmonics zeroed if even_filter
    (flat + filter => square). Index 0 = partial 1 (k=1, odd).
    """
    E = _resolve_envelope(t.envelope, P)
    k = np.arange(1, P + 1, dtype=np.float64)
    a = E / k                     # Brownian -6 dB/oct prescale: flat -> saw
    if t.even_filter:
        a[1::2] = 0.0             # zero k=2,4,6,... -> square from a flat envelope
    return a


def timbre_to_partials(p: TimbreParams, t1: Timbre, t2: Timbre | None = None):
    """Return (freqs[P], amps[P, 2], col_times[2], phases[P], duration).

    Same shape as image_synth.image_to_partials -> feeds render_additive as-is.
    amps has 2 identical columns (a held static spectrum); a time-varying amp
    envelope is a later concern, mirroring the image plane's per-column gains.
    """
    P = int(min(p.max_partials, MAX_PARTIALS))
    a = timbre_levels(t1, P)
    if t2 is not None and p.mix > 0.0:
        m = float(np.clip(p.mix, 0.0, 1.0))
        a = (1.0 - m) * a + m * timbre_levels(t2, P)
    a = a * p.level

    k = np.arange(1, P + 1, dtype=np.float64)
    div = p.freq_divisor if p.freq_divisor and p.freq_divisor > 0 else GLOBAL_GRID_DIVISOR
    freqs = k * p.f0 / div        # global grid k*f0/4 by default (measured)

    amps = np.repeat(a[:, None], 2, axis=1)          # [P, 2] held spectrum
    col_times = np.array([0.0, float(p.duration)])

    if p.phase_mode == "zero":
        phases = np.zeros(P, dtype=np.float64)
    else:
        # One phase set shared by both timbres (manual: T1 & T2 share phase data).
        rng = np.random.default_rng(p.seed)
        phases = rng.uniform(0.0, 2.0 * np.pi, size=P)

    return freqs, amps, col_times, phases, float(p.duration)
