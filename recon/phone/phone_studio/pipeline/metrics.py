"""The legibility ratio: how much of the plane survived, per unit of audio.

Machine metrics (pure numpy, grid-aligned original vs reconstruction):
  * SSIM  -- windowed structural similarity (the primary legibility proxy;
             tracks stroke structure, not just energy)
  * PSNR  -- pixel-level fidelity in dB
  * NCC   -- normalized cross-correlation (gain/offset-blind shape match)

Optional OCR legibility (graceful skip): if `pytesseract` + the tesseract
binary are available, OCR the human-view spectrogram PNG against the source
screenshot and report character-level accuracy. This is the closest proxy to
"can a person read it."

Density axes reported alongside, so every score is a point on the
transference-vs-legibility curve:
  * px/s        = pps x rows        (encoded pixels per second of audio)
  * bandwidth   = rows x f0/div     (occupied Hz)
  * px/(s x Hz) = pps x div / f0    (spectral packing density)
"""

from __future__ import annotations

import difflib
from dataclasses import dataclass

import numpy as np
from PIL import Image

from .preprocess import EncodedPlane


# --- image metrics -----------------------------------------------------------

def _box_mean(x: np.ndarray, w: int) -> np.ndarray:
    """Local mean over w x w windows via 2-D cumsum ('valid' region)."""
    c = np.cumsum(np.cumsum(x, axis=0), axis=1)
    c = np.pad(c, ((1, 0), (1, 0)))
    s = c[w:, w:] - c[:-w, w:] - c[w:, :-w] + c[:-w, :-w]
    return s / (w * w)


def ssim(a: np.ndarray, b: np.ndarray, win: int = 8) -> float:
    """Mean SSIM over win x win windows; inputs in [0,1] (L = 1)."""
    a = np.asarray(a, dtype=np.float64)
    b = np.asarray(b, dtype=np.float64)
    if a.shape != b.shape:
        raise ValueError(f"shape mismatch {a.shape} vs {b.shape}")
    w = int(min(win, a.shape[0], a.shape[1]))
    if w < 2:
        w = 2
    c1, c2 = 0.01 ** 2, 0.03 ** 2
    mu_a, mu_b = _box_mean(a, w), _box_mean(b, w)
    var_a = _box_mean(a * a, w) - mu_a ** 2
    var_b = _box_mean(b * b, w) - mu_b ** 2
    cov = _box_mean(a * b, w) - mu_a * mu_b
    num = (2 * mu_a * mu_b + c1) * (2 * cov + c2)
    den = (mu_a ** 2 + mu_b ** 2 + c1) * (var_a + var_b + c2)
    return float(np.mean(num / den))


def psnr(a: np.ndarray, b: np.ndarray) -> float:
    """Peak SNR in dB for [0,1] images; capped at 99 dB (identical inputs)."""
    mse = float(np.mean((np.asarray(a, float) - np.asarray(b, float)) ** 2))
    if mse <= 1e-20:
        return 99.0
    return float(10.0 * np.log10(1.0 / mse))


def ncc(a: np.ndarray, b: np.ndarray) -> float:
    """Normalized cross-correlation of mean-removed planes, in [-1, 1]."""
    a = np.asarray(a, float).ravel() - float(np.mean(a))
    b = np.asarray(b, float).ravel() - float(np.mean(b))
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom <= 1e-20:
        return 1.0 if np.allclose(a, b) else 0.0
    return float(np.dot(a, b) / denom)


# --- optional OCR ------------------------------------------------------------

def ocr_text(img: Image.Image) -> str | None:
    """Tesseract OCR of a PIL image; None when unavailable (graceful skip)."""
    try:
        import pytesseract
        return pytesseract.image_to_string(img)
    except Exception:
        return None


def char_accuracy(ref: str, hyp: str) -> float:
    """Character-level similarity of two texts (difflib ratio, 0..1)."""
    ref = " ".join(ref.split())
    hyp = " ".join(hyp.split())
    if not ref and not hyp:
        return 1.0
    return difflib.SequenceMatcher(None, ref, hyp).ratio()


# --- the report --------------------------------------------------------------

@dataclass
class LegibilityReport:
    ssim: float
    psnr_db: float
    ncc: float
    density_px_per_s: float
    bandwidth_hz: float
    px_per_s_hz: float
    duration_s: float
    ocr_accuracy: float | None = None    # None = OCR unavailable/skipped

    def row(self) -> dict:
        """Flat dict for CSV writers."""
        return {
            "ssim": f"{self.ssim:.4f}",
            "psnr_db": f"{self.psnr_db:.2f}",
            "ncc": f"{self.ncc:.4f}",
            "density_px_per_s": f"{self.density_px_per_s:.0f}",
            "bandwidth_hz": f"{self.bandwidth_hz:.0f}",
            "px_per_s_hz": f"{self.px_per_s_hz:.3f}",
            "duration_s": f"{self.duration_s:.2f}",
            "ocr_accuracy": ("" if self.ocr_accuracy is None
                             else f"{self.ocr_accuracy:.4f}"),
        }


def evaluate(ep: EncodedPlane, recon: np.ndarray,
             human_png: Image.Image | None = None,
             source_img: Image.Image | None = None) -> LegibilityReport:
    """Score one round trip. OCR runs only when both images are provided."""
    p = ep.params
    acc = None
    if human_png is not None and source_img is not None:
        ref = ocr_text(source_img)
        hyp = ocr_text(human_png)
        if ref is not None and hyp is not None:
            acc = char_accuracy(ref, hyp)
    return LegibilityReport(
        ssim=ssim(ep.plane, recon),
        psnr_db=psnr(ep.plane, recon),
        ncc=ncc(ep.plane, recon),
        density_px_per_s=ep.density_px_per_s,
        bandwidth_hz=p.bandwidth_hz,
        px_per_s_hz=p.pps * p.freq_div / p.f0,
        duration_s=ep.duration,
        ocr_accuracy=acc,
    )
