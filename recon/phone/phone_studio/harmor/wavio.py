"""Minimal WAV writer (stdlib `wave`, 16-bit PCM mono). No external deps."""

from __future__ import annotations

import wave

import numpy as np


def write_wav_mono(path: str, samples: np.ndarray, sr: int) -> None:
    """Write a float array in [-1, 1] to a 16-bit PCM mono WAV file."""
    x = np.clip(np.asarray(samples, dtype=np.float64), -1.0, 1.0)
    pcm = (x * 32767.0).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes(pcm.tobytes())
