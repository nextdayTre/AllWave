"""Source-aware spectrogram defaults: read what a file *is*, seed how we show it.

The companion viewer normally renders every file with one set of STFT defaults
(1024-pt FFT, full 0..Nyquist band, -120 dB floor). That is right for a clean
16-bit PCM master, but wasteful for a band-limited / lossy source: an 8 kHz
8 kbps MP3 has *nothing* above its ~3.4 kHz lowpass and a noise floor near
-15 dB, so the default view spends most of its pixels and color range drawing
dead band and codec hiss (see mp3_research/MP3_Supplement_8kbps_Mono.md §3, §5,
§10.3).

This module reads the cheap, decode-free metadata a file already carries -- WAV
header (sample rate, bit depth, channels) and the first MP3 frame header (MPEG
version, bitrate, sample rate, mono) -- and turns it into a `SourceProfile`.
`recommend()` then maps that profile onto concrete `SpectrogramParams` overrides:
crop the view to the usable band, size the FFT to the source's time grain, and
raise the dB floor for lossy sources. It only *seeds* defaults; the user can
still override everything in Settings.

Pure stdlib + numpy-free. MP3 parsing is header-only (no audio decode), so this
works as a probe even though the viewer cannot yet decode MP3 samples.
"""

from __future__ import annotations

import math
import wave
from dataclasses import dataclass, replace

from .spectrogram import SpectrogramParams

# Managed-field defaults for a clean, full-band PCM source. recommend() always
# resets the fields it manages to a profile-derived value (so reopening a clean
# file after a narrowband one restores these), and these are the "clean" end.
CLEAN_FFT = 1024
CLEAN_AMP_LOW_DB = -120.0
LOSSY_AMP_LOW_DB = -72.0          # ~quant noise floor of low-bitrate MP3 + headroom


@dataclass
class SourceProfile:
    """Decode-free description of an audio file, enough to seed display defaults."""

    container: str               # "wav" | "mp3"
    codec: str                   # "PCM" | "MP3"
    sample_rate: int
    channels: int
    bit_depth: int | None        # WAV only; None for MP3
    bitrate_kbps: float | None   # MP3 only
    mpeg_version: str | None     # "MPEG-1" | "MPEG-2" | "MPEG-2.5" (MP3 only)
    is_lossy: bool
    nyquist_hz: float
    usable_top_hz: float         # estimated highest freq carrying real signal
    summary: str                 # one-line human description


# ----------------------------------------------------------------------------
# WAV
# ----------------------------------------------------------------------------
def probe_wav(path: str) -> SourceProfile | None:
    """Read a WAV header (no sample decode) into a SourceProfile, or None."""
    try:
        with wave.open(path, "rb") as w:
            channels = w.getnchannels()
            sampwidth = w.getsampwidth()
            sr = w.getframerate()
    except Exception:
        return None
    bit_depth = sampwidth * 8
    nyq = sr / 2.0
    # PCM is not band-limited by the container; the whole band is "usable".
    ch = "mono" if channels == 1 else f"{channels}ch"
    return SourceProfile(
        container="wav",
        codec="PCM",
        sample_rate=sr,
        channels=channels,
        bit_depth=bit_depth,
        bitrate_kbps=None,
        mpeg_version=None,
        is_lossy=False,
        nyquist_hz=nyq,
        usable_top_hz=nyq,
        summary=f"WAV PCM {bit_depth}-bit {ch} {sr} Hz",
    )


# ----------------------------------------------------------------------------
# MP3 (frame-header parse only; tables from mp3_research §2)
# ----------------------------------------------------------------------------
# Bitrate (kbps) by version group, Layer III, index 0..15 (0 = free, 15 = bad).
_BITRATE_L3_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
_BITRATE_L3_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0]  # MPEG-2/2.5
# Sample rate (Hz) by version, index 0..3 (3 = reserved).
_SR_V1 = [44100, 48000, 32000, 0]
_SR_V2 = [22050, 24000, 16000, 0]       # MPEG-2
_SR_V25 = [11025, 12000, 8000, 0]       # MPEG-2.5


def _parse_mp3_header(b: bytes, off: int) -> dict | None:
    """Decode the 4-byte MPEG audio frame header at b[off:], if it is valid L3."""
    if off + 4 > len(b):
        return None
    h = (b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]
    if (h & 0xFFE00000) != 0xFFE00000:           # 11-bit frame sync
        return None
    version_id = (h >> 19) & 0x3                  # 00=2.5 01=reserved 10=2 11=1
    layer = (h >> 17) & 0x3                       # 01 = Layer III
    if version_id == 1 or layer != 0b01:          # only MP3 (Layer III) handled
        return None
    bitrate_idx = (h >> 12) & 0xF
    sr_idx = (h >> 10) & 0x3
    padding = (h >> 9) & 0x1
    channel_mode = (h >> 6) & 0x3                 # 11 = mono

    if version_id == 0b11:
        version, sr_tab, br_tab, frame_const = "MPEG-1", _SR_V1, _BITRATE_L3_V1, 144
    elif version_id == 0b10:
        version, sr_tab, br_tab, frame_const = "MPEG-2", _SR_V2, _BITRATE_L3_V2, 72
    else:
        version, sr_tab, br_tab, frame_const = "MPEG-2.5", _SR_V25, _BITRATE_L3_V2, 72

    bitrate = br_tab[bitrate_idx]
    sr = sr_tab[sr_idx]
    if bitrate == 0 or sr == 0:                   # free-format / reserved: skip
        return None
    frame_size = (frame_const * bitrate * 1000) // sr + padding
    if frame_size < 4:
        return None
    return {
        "version": version,
        "bitrate_kbps": bitrate,
        "sample_rate": sr,
        "channels": 1 if channel_mode == 0b11 else 2,
        "frame_size": frame_size,
    }


def _id3v2_size(b: bytes) -> int:
    """Bytes to skip for a leading ID3v2 tag (10-byte header + synchsafe size)."""
    if len(b) < 10 or b[:3] != b"ID3":
        return 0
    size = (b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]   # synchsafe
    return 10 + size


def probe_mp3(path: str, max_scan: int = 1 << 16) -> SourceProfile | None:
    """Find the first valid MP3 frame header and describe the stream. No decode."""
    try:
        with open(path, "rb") as f:
            buf = f.read(max_scan)
    except Exception:
        return None
    if not buf:
        return None

    start = _id3v2_size(buf)
    i = start
    end = len(buf) - 4
    while i <= end:
        if buf[i] != 0xFF:
            i += 1
            continue
        hdr = _parse_mp3_header(buf, i)
        if hdr is None:
            i += 1
            continue
        # Confirm with the next frame's sync when it fits in the buffer; if the
        # stream is shorter than two frames, accept this single valid header.
        nxt = i + hdr["frame_size"]
        if nxt + 4 <= len(buf):
            if _parse_mp3_header(buf, nxt) is None:
                i += 1
                continue
        return _profile_from_mp3(hdr)
    return None


def _profile_from_mp3(hdr: dict) -> SourceProfile:
    sr = hdr["sample_rate"]
    nyq = sr / 2.0
    bitrate = float(hdr["bitrate_kbps"])
    lowpass = _mp3_lowpass_hz(bitrate)
    usable = min(nyq, lowpass)
    ch = "mono" if hdr["channels"] == 1 else "stereo"
    return SourceProfile(
        container="mp3",
        codec="MP3",
        sample_rate=sr,
        channels=hdr["channels"],
        bit_depth=None,
        bitrate_kbps=bitrate,
        mpeg_version=hdr["version"],
        is_lossy=True,
        nyquist_hz=nyq,
        usable_top_hz=usable,
        summary=f"{hdr['version']} Layer III {ch} {sr} Hz {bitrate:.0f} kbps "
                f"(usable ~{usable/1000:.1f} kHz)",
    )


def _mp3_lowpass_hz(bitrate_kbps: float) -> float:
    """Rough encoder lowpass for a given bitrate (LAME-like). Hz.

    Approximates the cutoff a typical encoder applies: everything above it is
    quantized to zero, so it is the real top of the spectrum regardless of the
    sample rate's Nyquist. The 8 kbps -> 3.4 kHz anchor is from
    mp3_research/MP3_Supplement_8kbps_Mono.md §10.3; the rest is a monotone
    staircase covering common rates.
    """
    table = [
        (8, 3400.0), (16, 3800.0), (24, 6000.0), (32, 7700.0), (40, 10000.0),
        (48, 11000.0), (64, 15000.0), (96, 16000.0), (128, 17000.0),
        (160, 18000.0), (192, 19000.0),
    ]
    for max_br, hz in table:
        if bitrate_kbps <= max_br:
            return hz
    return 20000.0


# ----------------------------------------------------------------------------
# Dispatch + recommendation
# ----------------------------------------------------------------------------
def probe(path: str) -> SourceProfile | None:
    """Probe a file by extension, falling back to the other parser, else None."""
    lower = path.lower()
    if lower.endswith(".mp3"):
        return probe_mp3(path) or probe_wav(path)
    if lower.endswith((".wav", ".wave")):
        return probe_wav(path) or probe_mp3(path)
    return probe_wav(path) or probe_mp3(path)


def _nearest_pow2(x: float, lo: int, hi: int) -> int:
    """Power of two nearest to x (ties round up), clamped to [lo, hi]."""
    x = max(1.0, x)
    exp = math.log2(x)
    p = 1 << int(math.floor(exp + 0.5))           # nearest power of two
    return max(lo, min(hi, p))


def _fft_for(profile: SourceProfile) -> int:
    """FFT size matched to the source's time grain.

    A low-sample-rate source has a coarse native time grain (an 8 kHz MPEG-2.5
    frame spans 72 ms); a 1024-pt FFT there is a 128 ms window that smears two
    codec frames together. Target ~48 ms so the analysis window sits just under
    one frame -- enough frequency detail, honest time resolution. Full-rate
    sources keep the standard 1024-pt (~23 ms at 44.1 kHz) default.
    """
    sr = profile.sample_rate
    if sr <= 16000:
        return _nearest_pow2(sr * 0.048, 256, 1024)
    return CLEAN_FFT


def recommend(profile: SourceProfile,
              base: SpectrogramParams) -> tuple[SpectrogramParams, list[str]]:
    """Seed display params from a profile. Returns (params, human change notes).

    Only display fields are touched (FFT size, frequency view window, dB floor);
    colormap / window / overlap / freq-scale / amp-max carry over from `base`.
    The managed fields are set to absolute profile-derived values (not toggled),
    so opening a clean file after a narrowband one restores full-band defaults.
    """
    changes: list[str] = []
    fft = _fft_for(profile)
    amp_low = LOSSY_AMP_LOW_DB if profile.is_lossy else CLEAN_AMP_LOW_DB

    # Crop the view to just above the usable band; full band if nothing is dead.
    nyq = profile.nyquist_hz
    if profile.usable_top_hz < nyq * 0.999:
        f_view_max = min(nyq, profile.usable_top_hz * 1.08)   # a little rolloff headroom
        changes.append(
            f"view -> 0-{f_view_max/1000:.2f} kHz "
            f"(hides empty {f_view_max/1000:.2f}-{nyq/1000:.2f} kHz)")
    else:
        f_view_max = 0.0                                       # 0 = full band

    if fft != base.fft_size:
        ms = 1000.0 * fft / profile.sample_rate
        changes.append(f"FFT -> {fft} (~{ms:.0f} ms window for {profile.sample_rate} Hz)")
    if amp_low != base.amp_low_db:
        changes.append(f"noise floor -> {amp_low:.0f} dB")

    params = replace(
        base,
        fft_size=fft,
        amp_low_db=amp_low,
        f_view_min=0.0,
        f_view_max=f_view_max,
    )
    # Keep the display gate within the (possibly new) amplitude range.
    params.gate_db = min(max(params.gate_db, amp_low), params.amp_high_db)
    return params, changes
