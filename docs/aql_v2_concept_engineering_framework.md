# AQL (Audio Query Language) v2 — Concept & Engineering Framework

> **Status:** Architecture Specification (v2.1 — AllWave Use-Case Alignment)  
> **Host Engine:** **AllWave** (`studio/` + `src/engine/`) — 2D/4D browser-native spectrogram synthesizer (*The Infinite Compassion* suite alongside **The Ramanujan Chime** and **BitWave**).  
> **Core Idea:** Turn screenshots, documents, glyphs, and video frames directly into playable **WAV (uncompressed PCM)** cartridges whose spectrum *is* the visual—no external OCR pipeline, no separate "codebook" translation dictionary, and instant visual + auditory payoff in AllWave Studio.

---

## 1. Executive Summary

**AQL (Audio Query Language)** is a signal-domain storage and retrieval use case built directly on **AllWave**. Collections of visual assets (screenshotted text, forms, glyphs, logos, or video frames) are synthesized into continuous, streamable **WAV (PCM)** cartridges.

The immediate human experience is simple and tactile: **paste a screenshot of text, hear it, and read it directly inside the live spectrogram** (even pitching and gliding it on AllWave's tactile keyboard). Under the hood, that same WAV file doubles as a directly searchable visual archive:

* **Canonical Transfer & Compute Layer (WAV / PCM):** Raw PCM serves as the lossless ground truth for zero-decode DSP search and exact byte-range retrieval.
* **No OCR, No Separate "Codebook":** Visuals are never run through OCR or mapped through an abstract symbol dictionary. To search a WAV cartridge for a word or graphic, AllWave simply renders the query text or image snippet through the cartridge's own synthesis profile and correlates it directly against the signal.
* **Embedded Structural Offset Table (`AQLX`):** A lightweight RIFF metadata chunk inside the standard `.wav` container maps asset IDs to exact byte offsets, enabling fractional-bandwidth HTTP `Range` retrieval while keeping the file 100% playable in any audio player, DAW, AllWave Studio, or Ramanujan Chime Preset `#15`.
* **Optional Lossy Distribution Layer:** Perceptual codecs (MP3, Opus) and air-gapped acoustic channels are decoupled from the core WAV store and benchmarked against the canonical PCM baseline.

> **Relationship to BitWave:** AQL v2 operates strictly at **AllWave's 2D continuous spectrogram & WAV/PCM layer**. It does *not* require BitWave's 1D discrete nibble/register algebra—though BitWave frame stacks can optionally be ingested as another visual source if desired.

---

## 2. Core Architectural Shift: WAV-First Transfer Layer

Moving from an MP3-first design to a **WAV (PCM) transfer layer** removes perceptual distortion and codec framing overhead from the core engine:

| Dimension | Legacy v1 (MP3-First) | AQL v2 (WAV / PCM Transfer Layer) |
| :--- | :--- | :--- |
| **Random Access (HTTP `Range`)** | Fragile; MDCT window overlap and bit-reservoir dependencies require lookbehind pre-roll and delay compensation. | Deterministic byte math: $\text{byte\_offset} = \text{header} + \lfloor t \cdot f_s \rfloor \cdot \text{frame\_bytes}$. |
| **Search Compute Path** | Requires full codec decoding on every query scan before correlation can begin. | Zero-decode ingestion: raw PCM streams or memory-maps directly into CPU SIMD, GPU, or WebGPU correlators. |
| **Signal Fidelity** | Psychoacoustic masking, low-pass cutoffs, and pre-echo smear sharp letter strokes. | Bit-exact preservation; unconstrained sample rates, bit depths, and linear/log frequency grids. |
| **Metadata Packaging** | Non-standard ID3 tag workarounds outside audio framing. | Native RIFF chunk (`AQLX`) embedded cleanly inside standard `.wav` containers (ignored harmlessly by ordinary audio players). |

---

## 3. System Architecture (4-Layer Stack Mapped to AllWave)

AQL is organized into four decoupled layers that plug directly into AllWave's existing pure-JS DSP modules.

### Layer 1: Pluggable AllWave Synthesis & Conditioning Interface
* **Role:** Converts screenshots, text cards, and image sequences into continuous PCM waveforms (`AdditiveCore` / `renderTimeline`) and decodes PCM slices back into crisp spectrogram views (`computeStftViewport`).
* **Direct AllWave Primitives:**
  * **`encoding_profile`:** Uses AllWave's canonical `CHANNEL_PROFILES` (`src/engine/profiles.js`) and embeds the exact 64-byte L2 header (`studio/payload.js`) inside the cartridge metadata so every receiver knows `rows`, `cols`, `fMin`, `fMax`, `linear/log`, and `slotDur`.
  * **Analytic Level Normalization:** `LevelModel` (`src/engine/level.js`) equalizes slot RMS analytically before writing, keeping signal energy consistent across assets.
  * **High-Contrast Conditioning:** Light-background text screenshots auto-invert to luminous ink on pure black (and optional sparse `outline` conditioning eliminates background floor energy, sharpening match peaks).
* **Variable-Length Records:** Assets are not forced into uniform time slots; the offset table records both `byte_offset` and `byte_length` per asset.

### Layer 2: Canonical WAV Cartridge (Storage & Transfer Layer)
* **Container:** Standard RIFF/WAVE (`.wav`) or RF64 (for shards exceeding 4 GB).
* **Embedded `AQLX` Chunk:** A custom RIFF chunk inside the `.wav` containing:
  * Global cartridge metadata (`profile_id`, 64-byte AllWave L2 recipe, `sample_rate`, `channels`, `bit_depth`, `asset_count`).
  * Compact structural offset table mapping `asset_id` $\to$ `(byte_offset, byte_length, flags)`.
  * *Size footprint:* ~16 bytes per asset ($\approx 160\text{ KB}$ for 10,000 assets), replacing tens of megabytes of OCR/inverted-index overhead.
* **Immutable Sharding:** Active writes buffer into a local segment and seal into immutable `.wav` cartridges (e.g., 10,000 assets or 50–100 MB per shard) on S3, R2, GCS, or CDN storage.

### Layer 3: Direct Visual-to-Signal Correlator (Search Engine)
* **Role:** Executes OCR-free queries by rendering the user's query (typed text phrase, cropped screenshot, or reference logo) with the cartridge's active AllWave profile and correlating it directly against the stored signal—**no prebuilt symbol codebook required**.
* **Two-Tier Normalized Cross-Correlation (NCC):**
  * **Phase-Invariant Spectral / Envelope NCC (General Queries):** Correlates STFT magnitude slices (or AllWave's quadrature $I/Q$ envelope $\sqrt{I^2 + Q^2}$) using energy-normalized cross-correlation. This makes matching robust to arbitrary horizontal position and vertical placement (e.g., `"invoice"` anywhere on a page, or `"CAT in top third"` via band-restricted correlation).
  * **Phase-Locked 1D PCM FFT-NCC (Fast Aligned Scans):** When assets and query templates share slot-anchored alignment and deterministic Schroeder phase (`AdditiveCore`), overlap-add 1D FFT correlation sweeps raw memory-mapped PCM directly in milliseconds on SIMD/GPU hardware.
* **Intrinsic Visual Similarity Ranking:** Visually similar shapes or typography (e.g., `'0'` vs `'O'`, `'1'` vs `'l'`) naturally produce proportional NCC peaks without separate edit-distance logic; results rank directly by normalized confidence score.

### Layer 4: Optional Lossy Transport Profile (Resilience Layer)
* **Role:** Downstream transcoding of sealed WAV cartridges into lossy codecs (Opus, MP3) or acoustic speaker-to-mic transport (`mobile-air`, `radio-narrow`) for edge sharing.
* **Benchmarking:** Uses AllWave's sample-accurate cross-correlation alignment and `Solo Artifacts` (`Dry − Codec`) tools in `src/engine/mastering.js` to measure match-confidence retention directly against the canonical WAV ground truth.

---

## 4. Economics & Systems Differentiation

### Why Not Just `.tar`, `.parquet`, or WebDataset?
Packing 10,000 images into a single `.tar` or `.parquet` archive with a byte-offset sidecar already solves the **storage-operation tax** (collapsing 10,000 object `PUT`s into 1 `PUT` and enabling HTTP `Range` reads).

AQL's distinct advantage is **playable, in-format computability**:
* **Standard Archives:** Opaque compressed blobs that must be decoded and passed through OCR or vision models before they become searchable—and cannot be inspected or experienced directly as media.
* **AQL WAV Cartridges:** Stored directly in a continuous audio/spectral domain where humans can listen to and visually play any asset immediately in **AllWave Studio**, while DSP pipelines (SIMD, GPU, WebGPU) search exact text, fuzzy typography, spatial regions, and logos **with zero ETL, zero OCR, and zero decode overhead**.

### Search vs. Retrieval Bandwidth
AQL explicitly separates the bandwidth profiles of search and retrieval:
* **Retrieval (`GET /aql/image/{cartridge_id}/{asset_id}`):** Fractional bandwidth ($\approx 0.01\%$ of a 10,000-asset shard). The client or edge proxy reads the `AQLX` offset table and issues a standard HTTP `Range` request for the exact PCM byte span. The storage server decodes nothing.
* **Search (`POST /aql/search`):** Linear signal scan ($O(N \log N)$ via FFT) executed server-side or worker-side directly over memory-mapped PCM shards, returning only lightweight JSON match records (IDs, byte ranges, timestamps, and confidence scores).

---

## 5. Developer & Integration API Contract

Designed to sit cleanly behind **AllWave Studio (`studio/`)** and the shared agent tool registry (`src/agent/tools.mjs`):

### 1. Ingest & Seal
```http
POST /aql/ingest
Content-Type: multipart/form-data
```
* Accepts one or more visual assets (screenshots, PNGs, rendered text cards, or pre-synthesized PCM buffers).
* Appends to the active write buffer; seals into an immutable `.wav` cartridge with an embedded `AQLX` chunk once shard thresholds are met (or via explicit `POST /aql/seal`).

### 2. Signal-Domain Search
```http
POST /aql/search
Content-Type: application/json
```
```json
{
  "cartridge_id": "shard_0042",
  "query_type": "text | image | region",
  "query": "invoice",
  "spatial_filter": "optional_band_or_region",
  "min_confidence": 0.75,
  "limit": 20
}
```
* Renders the query snippet directly through the cartridge's active AllWave encoding profile, runs normalized correlation, and returns ranked matches:
```json
{
  "matches": [
    {
      "asset_id": "img_04819",
      "confidence": 0.94,
      "byte_offset": 21408256,
      "byte_length": 8820,
      "timestamp_sec": 242.72
    }
  ]
}
```

### 3. Fractional-Bandwidth Retrieval
```http
GET /aql/image/{cartridge_id}/{asset_id}
```
* Looks up `(byte_offset, byte_length)` in the cartridge's `AQLX` offset table.
* Executes an HTTP `Range: bytes={start}-{end}` fetch against object storage.
* Passes the retrieved PCM slice to AllWave's STFT decoder to render and play the asset immediately in AllWave Studio.

---

## 6. Phased Engineering Roadmap

1. **Phase 1 — Interactive Screenshot-to-Spectrogram Payoff (Shipped in AllWave Studio)**
   * `Ctrl+V` screenshot paste (with automatic light-page inversion), instant Text Card rendering, playable Tactile Piano Keyboard with portamento glide, and real-time `Live Play` scrolling STFT waterfall in `studio/keyboard-bench.js`.
2. **Phase 2 — WAV Cartridge & `AQLX` RIFF Container**
   * Implement the `.wav` cartridge writer/reader with embedded `AQLX` RIFF chunk support (carrying the 64-byte AllWave L2 profile + asset byte-offset table).
   * Support variable-length asset encoding and deterministic byte-range slice decoding.
3. **Phase 3 — Direct Visual-to-Signal Normalized Correlator**
   * Implement phase-invariant STFT/I-Q envelope NCC and fast 1D FFT-NCC directly over raw PCM buffers—no separate codebook required.
   * Validate exact text matching, fuzzy typography ranking, spatial band filtering, and logo/snippet matching.
4. **Phase 4 — 10,000-Asset Shard, HTTP `Range` & Lossy Benchmark**
   * Seal a 10,000-asset `.wav` cartridge onto object storage and connect search/preview endpoints into AllWave Studio (`studio/`).
   * Benchmark query latency, fractional-bandwidth retrieval, and MP3/Opus resilience via `src/engine/mastering.js`.
