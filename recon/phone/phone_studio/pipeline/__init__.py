"""Deliverable C: the unified documents -> audio -> spectrogram pipeline.

Encoder side of the boundary rule: `harmor/` is the faithful Harmor clone and
is never modified for pipeline needs; this package sits ON TOP of it and is
free to optimize for data-transference-vs-legibility. See
Unified_Pipeline_Spec.md (authority) and Pipeline_Authoring.md (channel model).
"""
