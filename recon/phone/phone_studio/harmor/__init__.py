"""Harmor replica — image-to-synthesis pipeline (offline, Python).

See Reconciled_Spec.md (repo root) for the authoritative design. The core
focus is the image-to-synthesis pipeline being near-identical to Harmor;
synth features beyond what the image path needs are deferred.
"""

from .engine import render_additive
from .image_synth import image_to_partials, ImageSynthParams
from .notes import note_to_freq
from .wavio import write_wav_mono

__all__ = [
    "render_additive",
    "image_to_partials",
    "ImageSynthParams",
    "note_to_freq",
    "write_wav_mono",
]
