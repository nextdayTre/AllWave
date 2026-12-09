"""Read an audio file to float mono.

WAV (PCM 8/16/24/32-bit + 32-bit float) is read directly with stdlib `wave` --
no third-party dependency, and it covers the synth's own rendered output.
Anything else (MP3, FLAC, ...) is decoded by shelling out to **ffmpeg** if it is
on PATH: ffmpeg writes a temporary WAV at the source's *native* sample rate
(important -- the spectrogram's Nyquist/profile crop is only meaningful at the
true rate), which we then read back through the same WAV path. ffmpeg is an
optional runtime tool, not a Python package; if it is absent we raise a clear
error and the WAV path still works on its own.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import wave

import numpy as np


def read_wav_mono(path: str) -> tuple[np.ndarray, int]:
    """Return (samples float64 in [-1, 1], sample_rate). Stereo is downmixed."""
    with wave.open(path, "rb") as w:
        n_channels = w.getnchannels()
        sampwidth = w.getsampwidth()
        sr = w.getframerate()
        n_frames = w.getnframes()
        raw = w.readframes(n_frames)

    if sampwidth == 1:  # 8-bit PCM is unsigned
        data = (np.frombuffer(raw, dtype=np.uint8).astype(np.float64) - 128.0) / 128.0
    elif sampwidth == 2:
        data = np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0
    elif sampwidth == 3:  # 24-bit packed little-endian
        b = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3).astype(np.int32)
        ints = b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16)
        ints = np.where(ints >= (1 << 23), ints - (1 << 24), ints)
        data = ints.astype(np.float64) / float(1 << 23)
    elif sampwidth == 4:
        # Could be int32 PCM or float32; wave doesn't tell us. Heuristic: if the
        # data fits in [-1.5, 1.5] as float32, treat as float; else int32 PCM.
        as_f32 = np.frombuffer(raw, dtype=np.float32)
        if as_f32.size and np.nanmax(np.abs(as_f32)) <= 1.5:
            data = as_f32.astype(np.float64)
        else:
            data = np.frombuffer(raw, dtype=np.int32).astype(np.float64) / float(1 << 31)
    else:
        raise ValueError(f"unsupported sample width: {sampwidth} bytes")

    if n_channels > 1:
        data = data.reshape(-1, n_channels).mean(axis=1)
    return data, sr


WAV_EXTS = (".wav", ".wave")


def ffmpeg_path() -> str | None:
    """Path to an ffmpeg executable (PATH, or $FFMPEG override), or None."""
    return os.environ.get("FFMPEG") or shutil.which("ffmpeg")


def decode_to_wav(src: str, dst: str, ffmpeg: str | None = None) -> None:
    """Decode `src` to a mono WAV at `dst`, preserving the native sample rate.

    Uses ffmpeg (`-ac 1`, no `-ar`, so the rate is unchanged). Raises
    RuntimeError if ffmpeg is missing or the decode fails -- the caller decides
    how to surface that.
    """
    exe = ffmpeg or ffmpeg_path()
    if exe is None:
        raise RuntimeError(
            "ffmpeg not found on PATH (set $FFMPEG or install it) — "
            "needed to open non-WAV audio")
    cmd = [exe, "-v", "error", "-y", "-i", src, "-ac", "1", "-f", "wav", dst]
    proc = subprocess.run(cmd, capture_output=True)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", "replace").strip()
        raise RuntimeError(f"ffmpeg could not decode {os.path.basename(src)}: "
                           f"{err or 'unknown error'}")


def read_audio_mono(path: str) -> tuple[np.ndarray, int]:
    """Return (samples float64 in [-1, 1], sample_rate) for WAV or, via ffmpeg,
    any other format. WAV is read directly; an unreadable WAV also falls back to
    ffmpeg (e.g. ADPCM). The temp WAV is removed before returning.
    """
    lower = path.lower()
    if lower.endswith(WAV_EXTS):
        try:
            return read_wav_mono(path)
        except Exception:
            pass                       # odd WAV codec: let ffmpeg try below
    fd, tmp = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    try:
        decode_to_wav(path, tmp)
        return read_wav_mono(tmp)
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass
