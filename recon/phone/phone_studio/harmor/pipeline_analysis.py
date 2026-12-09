"""Usable-region analyzer: what an export format keeps of an input image.

Given the image-synth params and an export target, this computes -- in image-row
terms -- which partials survive, how the rows fall across critical (Bark) bands,
and the time/frequency resolution limits the codec and the analysis display
impose. It then draws those regions onto the input image so you can author
inside them.

Confidence tiers (per Reconciled_Spec.md sec 0.1):
  * [FACT]  forward-pipeline constants (f0, pps, ceiling) and arithmetic, and
            anything measured by validate_pipeline.py.
  * [RECON] the MP3 encoder low-pass staircase and the Bark survival map -- these
            are reconstructed from mp3_research + Pipeline_Context.md, NOT yet
            measured end-to-end through this engine. validate_pipeline.py exists
            to promote them to [FACT].

Pure numpy + Pillow + stdlib (the synth-side dependency rule). Mirrors
spectrogram_info / image_synth / engine; keep in lockstep.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from PIL import Image, ImageDraw

from .engine import NYQUIST_CEILING_RATIO
from .image_synth import ImageSynthParams
from .spectrogram_info import SpectrogramInfo, spectrogram_info

# --- Bark / critical bands [RECON] -----------------------------------------
# Upper edges of the 24 Zwicker critical bands, Hz. Band i spans
# BARK_EDGES[i-1]..BARK_EDGES[i]. Matches the table in Pipeline_Context.md sec 6.
BARK_EDGES = (
    0, 100, 200, 300, 400, 510, 630, 770, 920, 1080, 1270, 1480, 1720, 2000,
    2320, 2700, 3150, 3700, 4400, 5300, 6400, 7700, 9500, 12000, 15500,
)


def bark_band(hz: float) -> int:
    """Critical-band number (1..24) containing `hz`; 25 if above the top edge."""
    for i in range(1, len(BARK_EDGES)):
        if hz <= BARK_EDGES[i]:
            return i
    return len(BARK_EDGES)


# --- MP3 encoder low-pass [RECON] ------------------------------------------
# Same staircase as harmor/display/source_profile.py (display branch); the
# 8 kbps -> 3.4 kHz anchor is from mp3_research/MP3_Supplement_8kbps_Mono.md.
_MP3_LOWPASS = (
    (8, 3400.0), (16, 3800.0), (24, 6000.0), (32, 7700.0), (40, 10000.0),
    (48, 11000.0), (64, 15000.0), (96, 16000.0), (128, 17000.0),
    (160, 18000.0), (192, 19000.0),
)


def mp3_lowpass_hz(bitrate_kbps: float) -> float:
    """Rough encoder low-pass cutoff (Hz) for a CBR MP3 bitrate. [RECON]"""
    for max_br, hz in _MP3_LOWPASS:
        if bitrate_kbps <= max_br:
            return hz
    return 20000.0


# Operational 8 kbps-mono survival bands, as fractions of the codec low-pass.
# [RECON] from MP3_Supplement_8kbps_Mono.md; see Pipeline_Context.md sec 6/7.
#   primary   = main picture region   (best detail survival)
#   secondary = bold secondary shapes (heavily degraded)
#   accent    = intermittent accents  (sparse / count1)
# Expressed in Hz so they are f0-independent; rows derived below.
PAINT_BANDS_HZ = {
    "primary": (150.0, 1200.0),
    "secondary": (1200.0, 2400.0),
    "accent": (2400.0, 3400.0),
}


@dataclass
class RegionReport:
    """Per-export usable-region analysis for one image, in row/Hz/column terms."""

    export_kind: str
    info: SpectrogramInfo                 # the shared forward-pipeline mapping

    # Vertical survival, in partial rows (1 = bottom):
    usable_rows: int                      # top surviving partial for this export
    engine_rows: int                      # capped by SR*nyquist_ratio
    codec_rows: int                       # capped by encoder low-pass (MP3 only)
    usable_top_hz: float
    render_path: str                      # how the SR cap was applied (MP3)

    # Paint regions (MP3 only; empty for WAV), as inclusive (lo_row, hi_row):
    paint_rows: dict = field(default_factory=dict)

    # Time resolution:
    codec_min_columns: float = 0.0        # min feature width to survive the codec
    analysis_smear_columns: float = 0.0   # display smear of the validation STFT

    def summary_lines(self) -> list[str]:
        i = self.info
        out = [
            f"export: {self.export_kind}",
            f"  forward grid: f0={i.f0:.2f} Hz, {i.hz_per_row:.2f} Hz/row, "
            f"{i.seconds_per_col*1000:.2f} ms/col, {i.partials} partial rows",
            f"  usable rows: 1..{self.usable_rows}  "
            f"(<= {self.usable_top_hz:.0f} Hz)  [{self.render_path}]",
        ]
        if self.export_kind != "wav16_mono":
            out.append(
                f"    engine cap {self.engine_rows} rows / codec cap "
                f"{self.codec_rows} rows -> min = {self.usable_rows}")
            for name, (lo, hi) in self.paint_rows.items():
                out.append(f"    {name:9s}: rows {lo}-{hi}")
            out.append(
                f"  time: features must be >= {self.codec_min_columns:.1f} cols "
                f"to clear one {self.export_kind} frame")
        out.append(
            f"  display: validation STFT smears ~{self.analysis_smear_columns:.1f} "
            f"cols (analysis, not signal loss)")
        return out


def _rows_for_hz_band(lo_hz: float, hi_hz: float, step_hz: float, cap_rows: int):
    """Inclusive (lo_row, hi_row) of partials whose freq falls in [lo_hz, hi_hz].

    step_hz is the Hz-per-row grid step f0/DIV (NOT f0 -- re-anchored 2026-07-02,
    the measured law is freq[k] = k*f0/DIV with DIV=4 on the default patch).
    """
    import math
    lo = max(1, math.ceil(lo_hz / step_hz))
    hi = min(cap_rows, math.floor(hi_hz / step_hz))
    if hi < lo:
        return None
    return (lo, hi)


def analyze(
    width: int,
    height: int,
    params: ImageSynthParams,
    export_kind: str = "wav16_mono",
    *,
    render_sr: int = 44100,
    mp3_bitrate_kbps: float = 8.0,
    mp3_sample_rate: int = 8000,
    render_native_sr: bool = False,
    nyquist_ratio: float = NYQUIST_CEILING_RATIO,
    analysis_fft: int = 8192,
) -> RegionReport:
    """Compute the usable-region report for an image of the given dimensions.

    export_kind: "wav16_mono" or "mp3_8kbps_mono".
    render_native_sr: if True, the engine renders at mp3_sample_rate (so the
        engine Nyquist guard bites); if False (default, realistic delivery), the
        engine renders at render_sr and only the encoder low-passes -- so the
        codec low-pass governs, not the engine ceiling. Resolves the path
        ambiguity flagged in Pipeline_Context.md sec 9.
    """
    import math

    is_mp3 = export_kind == "mp3_8kbps_mono"

    # The forward grid is reported at the rate the engine actually renders.
    eng_sr = mp3_sample_rate if (is_mp3 and render_native_sr) else render_sr
    info = spectrogram_info(width, height, params, eng_sr, nyquist_ratio)

    # Hz-per-row grid step = f0/DIV (re-anchored 2026-07-02; hz_per_row comes
    # from spectrogram_info so this module cannot drift from the engine).
    step = float(info.hz_per_row)

    engine_rows = math.floor(nyquist_ratio * eng_sr / step)
    engine_rows = max(0, min(info.partials, engine_rows))

    if is_mp3:
        codec_hz = mp3_lowpass_hz(mp3_bitrate_kbps)
        # The delivered MP3 is also hard-bounded by its own Nyquist.
        codec_hz = min(codec_hz, mp3_sample_rate / 2.0)
        codec_rows = max(0, min(info.partials, math.floor(codec_hz / step)))
        if render_native_sr:
            usable_rows = min(engine_rows, codec_rows)
            path = f"native {mp3_sample_rate} Hz render (engine cap bites)"
        else:
            # Encoder low-pass governs; engine ran high so its ceiling is moot.
            usable_rows = codec_rows
            path = f"render {render_sr} Hz -> encode {mp3_sample_rate} Hz (codec low-pass governs)"
        usable_top_hz = usable_rows * step
        paint_rows = {}
        for name, (lo, hi) in PAINT_BANDS_HZ.items():
            band = _rows_for_hz_band(lo, hi, step, usable_rows)
            if band:
                paint_rows[name] = band
        # MPEG-2/2.5 granule = 576 samples at the coded rate.
        frame_ms = 576.0 / mp3_sample_rate * 1000.0
        codec_min_cols = (frame_ms / 1000.0) / info.seconds_per_col
    else:
        codec_rows = 0
        usable_rows = engine_rows
        usable_top_hz = usable_rows * step
        path = f"{render_sr} Hz render, engine Nyquist guard only"
        paint_rows = {}
        codec_min_cols = 0.0

    analysis_smear_cols = (analysis_fft / render_sr) / info.seconds_per_col

    return RegionReport(
        export_kind=export_kind,
        info=info,
        usable_rows=usable_rows,
        engine_rows=engine_rows,
        codec_rows=codec_rows,
        usable_top_hz=usable_top_hz,
        render_path=path,
        paint_rows=paint_rows,
        codec_min_columns=codec_min_cols,
        analysis_smear_columns=analysis_smear_cols,
    )


# --- Overlay rendering ------------------------------------------------------
def _row_to_y(k: int, height: int, partials: int) -> int:
    """Pixel y (top=0) of the top edge of partial-row k (1 = bottom row)."""
    return int(round(height * (1.0 - k / partials)))


# Region colors (RGB). Paint bands are translucent fills; caps are solid lines.
_FILL = {
    "primary": (40, 200, 90),
    "secondary": (210, 180, 40),
    "accent": (210, 110, 40),
}
_CAP_MP3 = (235, 70, 70)
_CAP_WAV = (235, 200, 60)


def render_overlay(image_path: str, report: RegionReport, out_path: str,
                   alpha: int = 70) -> None:
    """Draw the usable region + paint bands onto a copy of the input image."""
    base = Image.open(image_path).convert("RGB")
    W, H = base.size
    P = report.info.partials
    overlay = Image.new("RGBA", base.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)

    # Shade paint bands (MP3).
    for name, (lo, hi) in report.paint_rows.items():
        y_top = _row_to_y(hi, H, P)
        y_bot = _row_to_y(lo - 1, H, P)
        d.rectangle([0, y_top, W - 1, y_bot], fill=_FILL[name] + (alpha,))

    base = Image.alpha_composite(base.convert("RGBA"), overlay).convert("RGB")
    d = ImageDraw.Draw(base)

    def hline(k: int, color, label: str):
        y = _row_to_y(k, H, P)
        y = max(0, min(H - 1, y))
        d.line([(0, y), (W - 1, y)], fill=color, width=2)
        d.text((4, max(0, y - 12)), label, fill=color)

    if report.export_kind == "wav16_mono":
        hline(report.usable_rows, _CAP_WAV,
              f"WAV ceiling: row {report.usable_rows} "
              f"({report.usable_top_hz/1000:.1f} kHz)")
    else:
        hline(report.usable_rows, _CAP_MP3,
              f"MP3 usable top: row {report.usable_rows} "
              f"({report.usable_top_hz/1000:.2f} kHz)")
        for name, (lo, hi) in report.paint_rows.items():
            y = _row_to_y(hi, H, P)
            d.text((W - 150, max(0, y - 12)),
                   f"{name} <= row {hi}", fill=_FILL[name])

    base.save(out_path)
