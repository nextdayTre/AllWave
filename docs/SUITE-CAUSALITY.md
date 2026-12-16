# Suite Causality — *The Infinite Compassion* (Ramanujan Chime ⇌ BitWave ⇌ AllWave)

**Plain-English Relational Map, Bidirectional $z = 0$ Portal, Free-Compute Identities & GUI Design Filter**
*Companion to [`docs/FOURIER-SPEC.md`](./FOURIER-SPEC.md), [`docs/AGENT-INTERFACE.md`](./AGENT-INTERFACE.md), `Ramanujan Sphere/docs/VESSEL-CALCULUS.md`, `Ramanujan Sphere/docs/TRIAD-COMPRESSION-BRIDGE.md`, and `BitWave/docs/BITWAVE-ECOSYSTEM-MAP.md`.*

> **Purpose & System Title (*The Infinite Compassion*):** Keep all three tools mathematically honest while describing how they actually behave from the **sound-designer / DAW seat**. The unified system and eventual publication are titled ***The Infinite Compassion*** — pairing italicized mathematical/musical **$\infty$** with ***Compass-ion*** (directional $\mathbb{Z}_4$ compass polarity and a **bidirectional, free-compute amorphic waveform model** rather than one-way "compression"). Designed to be shared directly across sessions in the **Chime**, **BitWave**, and **AllWave** repositories so every UI control and bridge parameter has a clear, shared causal reason to exist.

---

## 1. The Plain-English Rosetta Stone (DAW / Sound-Design View)

The triad is one closed, **bidirectional 3D $\rightleftharpoons$ 1D $\rightleftharpoons$ 2D/4D** instrument:
- **Ramanujan Chime (3D)** is the continuous geometric generator, spatial vessel, and 3D cavity modulator.
- **BitWave (1D)** is the discrete, zero-float integer translation layer & binary logic engine (intentionally FFT-free).
- **AllWave (2D/4D)** is the continuous ISTFT synthesizer, multi-track DAW timeline, sparse image/event-cam carrier, and infinitely configurable STFT / PCM optical bench.

In BitWave, registers are physically called **Frames** and the stacked display is called **Lanes**. Across the full suite, their *functional roles* map 1:1 to a DAW:

| Functional Role | **Ramanujan Chime** (3D Source & Cavity) | **BitWave** (1D Translation Layer) | **AllWave** (2D/4D DAW & Optical Bench) |
|---|---|---|---|
| **One simultaneous signal** | A vessel voice (`OSC A 1/R`, `OSC B 1/r`, `Wall 1/Δr`, `I cos`, `Q sin`, `−P`, `P̄`) | A **Register / Frame** inside a Lane (`A`, `B`, `Z1`) | A **DAW Track** under the spectrogram (`Mute`, `Solo`, `Ø Polarity`) |
| **One time slice (`T`-window)** | One Morlet / Archimedes slice window ($\Xi = 2^\sigma T$) | The **2D view width** ($M$ nibbles across the window, e.g. 16 or 64 samples) | **One Measure / Slot** (`M1`, `M2`, … at `slotDur`) |
| **Advancing in time / Phase** | Sweeping **Phase $\phi$ (P-Family)**, slice `z(t)`, Floor-Speed, or collapse $(\lambda, \kappa)$ | **Stepping / Cycling** registers (`ROL/ROR`, `05 // MOTION` LFO, or log rows) | Advancing along the **Timeline** — **Phase $\phi$ I/Q automation lane** — or **live-streaming per `T`-window** |
| **Octave scaling ($2^k$)** | **4 Dyadic Exponents:** `Sentinel σ`, `Floor T ζ` (`Ξ=1`), `Clef m` (`+LCS`), `LFO Clef` | **Bitwise Octave-Tiling:** $R_W^{(2^k)} = R_w \cdot \frac{2^W-1}{2^w-1}$ (`64b→32b→16b→8b`) | Dyadic harmonic transposition ($f_p \mapsto 2^k f_p$) & pitch-invariant `slotDur` |
| **Vertical scale** | Cavity & outer shell radii (`r .. R`, $\sin\psi = r/R$, $\cos\psi = H/R$) | **4-bit nibble height (`0x0..0xF`)** centered on `0x8` midpoint | **Amplitude (PCM Y / Bit-Depth)** or **Frequency (STFT Y)** |
| **Derived / Bus math** | Quadrature blue chords & twins (`−P`, `P̄`), `Z = A − K` residual | **`04 // DERIVE`** (`AND`, `OR`, `XOR`, `ADD`, `SUB` — e.g. `A − B → Z1`) | **Derived Bus Track** (Null-Diff `A − B`, Cavity Core/Shell split, Track Mix) |
| **Bidirectional $z = 0$ Portal** | **$\lambda: 0 \to 1$** collapses 3D vessel onto $z = 0$; **$\lambda: 1 \to 0$** expands 2D slice out into 3D cavity & Order-$N$ winding nodes! | Discrete 1D ridge / register skeleton & `A − B` differential at the $z = 0$ seam | Sparse 2D **Image / Event-Cam / Spectrogram** plane exported to $z = 0$ and resynthesized back via `stpg-vec/1`! |

> **Implementation note (`src/agent/triad.mjs` & `studio/studio.js`):** Both `.bitwave.json` (reading `op` and `binop`) and `chime-triad/1` packets now keep parallel `lanes[]` paired inside the same `T`-window and route them directly onto AllWave's parallel DAW Tracklist (`Track A`, `Track B`, `Derived Bus Z`), honoring `Attract κ` ↔ `latticePull`, `cavity.eta` ($\pm r$ rails), `dyadic` exponents, and `pFamily` unitary I/Q rotation (`inspect_triad` / `build_timeline` / `window.__stpg`).

---

## 2. Four Core Causal Levers (Free Compute & Geometry)

### 2.1 Collapse ($\lambda$) & Attraction ($\kappa$) as `0%–100%` Wet/Dry Gradients
In the Chime, **Collapse ($\lambda$)** and **Attraction ($\kappa$)** are both time-dependent *and* proportional `0%–100%` wet/dry controls—not just binary endpoints:

- **Collapse ($\lambda$: `0% → 100%`) — Dimensionality Wet/Dry:**
  - `0%`: Full 3D hollow-sphere state (all depth/spatial modulation intact).
  - `50%`: 2D planar slice (Archimedes flat projection).
  - `100%`: Pure 1D collapsed skeleton `K` (BitWave hex register).
- **Attraction ($\kappa$ vs. `latticePull`: `0% → 100%`) — Continuous $\rightleftharpoons$ 4-Bit Lattice Pull:**
  - Pulls between the continuous vessel wave and the discrete 4-bit nibble grid centered on the `0x8` void pivot. **Convention note across repos:** In the Chime UI, `Attract κ = 1` attracts BitWave *into* the continuous Chime wave (`nullDb = −∞ dB`), whereas `latticePull` (`1 − κ` on the wire) pulls continuous amplitudes *onto* the 4-bit nibble lattice (`soft-quantize / midpoint-gate`). Both `collapse.kappa` and `collapse.latticePull` are emitted explicitly in `chime-triad/1` so neither convention is ambiguous.
- **Free compute on the gradient:**
  Once you have the dry/uncompressed signal `A` and its collapsed BitWave target `K`, every intermediate wet/dry state is a proportional blend (`(1 − w)·A + w·K`), and **`Z = A − K`** is the exact **shed-dimension residual**—routable onto its own parallel track at virtually zero compute cost so you can audition or inspect *only* what compression stripped away.

### 2.2 Cylinder → Sphere vs. Cylinder → Collapse
Three distinct geometric regimes explain why the *same* register or wave sounds and analyzes differently across the suite:

| Geometry | Sound-Design / DSP Equivalent | Where It Appears |
|---|---|---|
| **Cylinder** | **Unwindowed steady-state periodic loop** — constant amplitude across the window, infinite sustain, zero edge taper | BitWave register cycling via `ROL`/`ROR`; `Rectangular` STFT window; sustained oscillator cycle |
| **Sphere / Morlet** | **Tapered finite grain** — amplitude pinches smoothly to zero at both ends of the window | Chime hollow-sphere / analytic Morlet packet; `Hann` / `Blackman-Harris` / Gaussian windowed STFT or grain |
| **Collapse (1D Line)** | **Flattened discrete skeleton `K`** — depth collapsed onto a 1D nibble register | BitWave hex frame (`0x0..0xF` centered at `0x8`); 4-bit quantized PCM floor |

- **Cylinder → Sphere:** Windowing / enveloping a looping wave into a smooth, click-free grain (eliminating spectral leakage / edge clicks).
- **Cylinder → Collapse (direct):** Flattening a periodic loop directly into a 1D discrete register *without* tapering—producing razor-sharp integer harmonics when cycle-locked to the `T`-window, or deliberate edge transients / sidelobes when cut off-cycle.

### 2.3 Floor-Speed Modulation ($\Xi = 2^\sigma T$) — Pitch-Invariant Time-Axis FM
Chime's **Floor-Speed**, BitWave's **`05 // MOTION`** step rate (`rot L`, `8/s`, `B sync`), and AllWave's **horizontal scan rate (`speed` / `T`-window cadence)** are the exact same control:

- **Pitch (Y-axis) and Scan Speed (X-axis) are decoupled:** Carrier frequencies (`freqs`, `SR`) determine vertical pitch, while Floor-Speed determines how fast columns, nibbles, or measures advance horizontally.
- **Live modulation without WAV printing:** Modulating Floor-Speed in real time (via LFO, envelope, or a BitWave register) lets the *same* static register or image stretch into frozen spectral pads (slow floor = higher frequency resolution per slice) or compress into rhythmic, percussive bursts (fast floor = pushing toward the Gabor pixel-rate ceiling $R \times C_s \le B$) without rendering or rebuilding a timeline.
- **Live vs. Print separation:** Live synthesis streams `T`-window states straight into the `AudioWorklet` + rolling STFT/PCM view; an explicit **Capture** action prints those `T`-windows onto AllWave's timeline as discrete measures (`M1, M2, …`) whenever you want to freeze, inspect down to the sample floor, or export.

### 2.4 Red Cavity Rails ($\pm r$) & Quadrature Blue Chords (Free Compute)
Two visual elements from the Chime's `1 • Scopes` dock translate directly into zero-cost DSP primitives in AllWave:

- **Red Cavity Rails ($\pm r$ inside outer ceiling $\pm R$):**
  - The normalized cavity ratio $\eta = r / R$ is literally AllWave's **soft-knee / threshold** (`KNEE` in `studio/studio.js`).
  - Splitting any signal at $\pm r$ produces a **lossless additive decomposition**:
    $$s_{\text{cavity}}(t) = \operatorname{clamp}(s(t), -r, +r), \qquad s_{\text{shell}}(t) = s(t) - s_{\text{cavity}}(t)$$
    Because $s_{\text{cavity}} + s_{\text{shell}} \equiv s$ bit-for-bit, it serves simultaneously as a **visual limiter/threshold**, a **multi-track core-vs-transient separator**, and a **4-state BitWave frame comparator** (`+shell`, `+cavity`, `-cavity`, `-shell` relative to `0x8`).
- **Quadrature Blue Chords (sign-flips & sums, zero trig / zero FFT):**
  - From any complex/quadrature pair $(x, y)$, sign inversions and additions yield pure **Cosine / Mid (`P + P̄ = 2x`)**, pure **Sine / Side (`P − P̄ = 2iy`)**, antipodal inverse (`−P`), and **Polarity-Inversion Null Tests (`A + (−B)`)**.
  - On AllWave's dBFS STFT bench, `A + (−B)` directly visualizes *only* the exact spectral/sample difference between two tracks, two bit depths, dry vs. collapsed (`A − K`), or original WAV vs. compressed/air-gap playback.

---

## 3. Fourier Duality — Two Explicit Ways a BitWave Register Feeds AllWave

Because BitWave's own premise is *"registers as waveforms — every nibble is a sample"*, a BitWave register crossing into AllWave can legitimately mean two different things. Making this a single explicit **Interpret As** toggle eliminates all guesswork:

1. **`Waveform` (Time-Domain PCM / Wavetable Cycle):**
   - The register's $M$ nibbles (`0x0..0xF` mapped to `[-1, +1]` around `0x8`) are a **4-bit time-domain waveform** spanning one cycle or one `T`-window.
   - Stepping/rotating (`ROL`/`ROR`) shifts phase smoothly; inspecting it in AllWave's **STFT** immediately displays its true harmonic spectrum (e.g., BitWave's `sine` preset resolves into a single fundamental line + faint 4-bit quantization harmonics).
2. **`Spectrum` (Frequency-Domain Partial Envelope):**
   - Each nibble sets the amplitude of a vertical frequency row $f_p$ inside AllWave's **Model plane** (fed into `AdditiveCore` ISTFT synthesis).
   - Stepping frames animates the harmonic spectrum over time across measures.

---

## 4. Sample Rate & Bit Depth as Analytical Coefficients

Because AllWave's timeline slots are exact-duration measures (`slotDur × SR` samples):

- **Sample Rate (`SR`)** sets both the Nyquist frequency ceiling and the horizontal dot spacing on AllWave's **Chime Floor** (`spp < 1` individual sample dots in Slice A). Locking FFT sizes to measure subdivisions yields exact integer-cycle analysis windows with minimal leakage.
- **Bit Depth (`4-bit`, `8-bit`, `16-bit`, `24-bit`, `32f`)** links BitWave directly to AllWave's optical bench:
  - `4-bit` = BitWave's exact 16-level hex nibble (`0x0..0xF`).
  - Sweeping bit depth on a Track lets you simultaneously watch the discrete sample dots stair-step on the **PCM Chime Floor** *and* watch the quantization noise floor rise in absolute **dBFS** on the **STFT** right above it—or isolate the pure quantization error via a **Null-Diff (`32f − 4-bit`)** bus track.

---

## 5. Cross-Repo Wire & Parameter Checklist (For Chime / BitWave Sync)

When verifying or extending `BroadcastChannel('bitwave-feed')`, `.bitwave.json`, or `stpg-vec/1` from the **Chime** or **BitWave** repo, these are the exact causal parameters AllWave wants to receive (all optional, graceful defaults):

| Group | Fields to Align Across Repos (`chime-triad/1` & `stpg-vec/1`) | Causal Target in AllWave |
|---|---|---|
| **Parallel Tracks (Lanes)** | `lanes[].{ id, label, a, b, op, z, showB, bSync }` | Parallel DAW Tracks (`A`, `B`, derived `Z`) in the same `T`-window |
| **Register Geometry** | `widthBits`, `nibbles`, `domain: "waveform" \| "spectrum"` | `T`-window sample length & `Waveform ↔ Spectrum` interpretation |
| **Collapse Gradient** | `collapse.{ lambda, kappa, latticePull, geometry, residualRms, residualDb }` | Wet/Dry morph (`A ↔ K`), residual track (`A − K`), `cylinder \| sphere \| collapse` envelope |
| **Vessel Cavity & Radial Cosine** | `cavity.{ r, R, eta, sinPsi, cosPsi, throatHalfH, solidRingArea }` | Red cavity rails ($\pm r$), soft-knee threshold, core/shell split ($\sin^2\psi+\cos^2\psi=1$) |
| **Dyadic Octave Pipeline ($2^k$)** | `dyadic.{ sigma, zeta, xi, xiLock, clefM, harmonicMul, lcsReduce, lcsGcd, lfoClef, effectiveCycles, recommendedWidthBits, atomHex, repunitHex }` | Pitch octave (`σ`), harmonic comb transposition (`2^clefM`), minimal seamless loop (`LCS`), BitWave octave-tiling identity |
| **Time & Motion** | `floorSpeed` ($\Xi$), `lfo.{ mode, rateHz, clef }`, `slotDur` (`T`-window) | Pitch-invariant scan speed & live `T`-window stepping rate |
| **Quadrature & Phase $\phi$ P-Family** | `orderN`, `cosHex`, `sinHex`, `polarity` (`+1 / -1`), `pFamily.{ phaseRad, phiDeg, cosPhi, sinPhi, quadrant, bitShiftK, iqMatrix }` | I/Q quadrature synthesis, `Ø` polarity inversion, zero-compute **Phase $\phi$ DAW automation lane** (`automation.pFamily[]`) |
| **Bidirectional $z = 0$ Portal** | Inverse path (`AllWave 2D outline/event frame → Chime z = 0 → λ: 1 → 0 3D cavity expansion → stpg-vec/1`) | Turns any 2D spectrogram / Event-Cam frame into a live Chime-modulated 3D cavity synth & morphed resynthesis |

### 5.1 Shipped Chime Destination Reference (`Preset #15` — Live $z = 0$ Portal)

The bidirectional $z = 0$ portal is now shipped in **The Ramanujan Chime** (`C:\Users\trevor\Documents\Ramanujan Sphere`) as **Preset `#15`** (*AllWave Slice — 3D Collapse λ ↔ Plasma-Orb Morph μ*, deeplink `http://127.0.0.1:8080/?preset=15`):

- **Zero-Decoder Acoustic L2 + STFT Ingestion:** Any AllWave WAV/MP3 export carrying the 64-byte L2 Slot-0 `'ST'` + CRC16-CCITT preamble (`studio/payload.js` / `studio/preamble.js`) is auto-framed to its embedded `slotDur` and `profile` on upload in `6 · Floor WT`; out of the box, Preset `#15` runs a deterministic 24-frame **Plasma-Orb** showreel (`physical-archive` Vinyl/WAV, `sr = 28 kHz`, Sobel+NMS **Canny** sparse outline default) through genuine `PCM → L2 → 1024-pt STFT` round-trip with an explicit **`STFT | Model`** honesty toggle and live provenance badge.
- **Exact Quadrature Endomorphism (`AllWave Morph μ`) & Coherent Wireframe:** At $\lambda = 1$, sweeping `μ: 0 → 1` transforms the collapsed 1D waveform cleanly into the 2D AllWave spectrogram disc under $\cos^2(\frac{\pi}{2}\mu) + \sin^2(\frac{\pi}{2}\mu) \equiv 1$ (eliminating dual-layer clutter), while the 26×26 polar wireframe mesh modulates coherently from STFT magnitude, frequency-gradient cosine, Event-Cam $\Delta$, and continuous Klein Four-Group ($V_4$) reflections.
- **Live Monitor Audio, Pure-Volume Mute & STFT-Driven 3D Unwind:** Clicking Sound plays the synthesized PCM (or uploaded WAV/MP3) live through studio monitors, with pure-volume Mute controls (`#btnItWaveAudio`, persistent bottom-dock `#btnDockMute`, and `6 · Floor WT`) that never freeze visual animation. Unwinding **`Collapse λ: 1 → 0`** keeps monitor volume steady while live STFT `scanFrac`, `peakFreqHz`, and active-column energy continuously drive the unwound 3D Morlet helix & Klein $V_4$ twins — and feed the Chime's zero-overhead ModMatrix vantage tap **`tap_itwave` (`AllWave STFT`)** (`Freq f`, `Phase φ`, `Cavity r`, `Order N`, `Collapse λ`, etc.).
- **Live Cross-Dimensional Monad (`Σ Seed`):** The Chime's `Σ Seed` ribbon dynamically renders the active Cross-Dimensional Harmonic Monad $\mathcal{S}_d(N) = A_d(\cos\theta_N, \sin\theta_N)$ alongside live `STFT·L2✓` / `MODEL` provenance and the ticking 16-nibble hex register stream throughout collapse and morph.

### 5.2 Live Adaptive-ADSR Multi-Track Klein Synth (`studio/synth.html`)

Extending Fragment-style live webcam/screen synthesis with AllWave's quadrature mathematics, `studio/synth.html` runs a **4-Voice Full-Range Dynamic-Adaptive ADSR Klein $V_4$ Bank** (`src/engine/adaptive-adsr.js` + `src/engine/live-slice-processor.js` + `src/engine/live-slice-engine.js` + `src/engine/live-video.js`) directly in a browser-native stereo `AudioWorklet`:

- **Full-Range Feature-Driven ADSR (Not Pitch-Splitting):** All 4 voices span partials $0 \dots P-1$ and decompose incoming live video/screen columns by local temporal behavior so every visual feature uses the simplest, sharpest waveform:
  - **V1 `+cos` Sustain (*Cylinder*):** slow smooth A/R (`26 ms / 36 ms`) for persistent horizontal contours with minimal vertical sidelobes.
  - **V2 `+sin` Grain (*Sphere/Morlet*):** fast A/R (`3.5 ms / 7.5 ms`), $90^\circ$ orthogonal to V1 so sharp vertical edges and dots pop cleanly without beating.
  - **V3 `I/Q` Staggered Overlap (*Legato*):** alternating odd/even quadrature handoff (`9 ms / 16 ms`) for moving/curving strokes.
  - **V4 `−cos` Active Edge-Brake (*`Ø` Antipodal*):** brief polarity-inverted pulse (`1.5 ms / 6.5 ms`) fired on sharp bright-to-black drops to cancel release smear (`−2.35 dB` measured post-cutoff tail reduction in `test_adaptive_adsr.mjs`).
- **Live Webcam / Screen / Calibration Sources & Chime Parity:** Supports live **Webcam** (`getUserMedia`), **Screen / Window capture** (`getDisplayMedia`, enabling live visual feedback loops with a running Ramanujan Chime tab), and a deterministic **Test Pattern** for instant **Single / 2-Voice I/Q / 4-Voice Klein ADSR** A/B comparison on the shared `SpectrogramField` STFT display. Includes Chime `Engine.archimedesSliceSpec` differential parity (`Off | Null − | Sum + | Mod ×` + `Freeze Ref`), stereo `I/Q` routing (`L = cos, R = sin`), unitary `pFamily` Phase $\phi$ rotation, sparse-row skipping (`max|Δ| = 0` vs. dense), `itwave-slice/1` `BroadcastChannel('bitwave-feed')` sync, and one-click **Capture WAV (L2)** with blind-decodable CRC16 Slot-0 preamble for Studio / Chime Preset `#15`.

---

## 6. Fundamental AllWave GUI Design Filter (Slices A → B → C)

To keep AllWave visually calm and modular—matching BitWave's compact card discipline rather than piling on disconnected panels:

- **Slice A — RX11 / Chime-Floor Optical Bench *(Implemented)*:**
  - `Model | STFT | Flipbook / Δ` stage modes, inline `PCM ⇌ Spec` blend (`0–100%`), continuous X/Y zoom down to `spp < 1` sample dots, even measure gridlines (`M1, M2…`), right-hand Hz ruler + active LUT colorbar, hover telemetry (`time · #sample · Hz · dBFS`), and closed-by-default **Spectrogram & STFT Settings** modal (12 periodic windows, 9 palettes, absolute dBFS floor/ceiling/gate, frequency reassignment).
- **Slice B — Fundamental Tracklist, Analytical Lenses, Live Adaptive Synth & Unified GUI *(Implemented)*:**
  - **Two-View Nota-Style DAW ⇄ Fullscreen Optical Bench (`studio/index.html`):** Vinyl-label timecode/bar/rate placard (`00:00.000 | BAR | 48 kHz · cols/s`), collapsible left Source Browser, Overview Minimap with zoom bracket, expandable `Master Bench` (`Tab` / `Pop Out ↗` with **Marquee Time × Hz Measure** tool), violet `Image / Album` horizontal clip lane, parallel `Track A / Track B / Derived Bus Z` waveform lanes (`Mute`, `Solo`, `Ø Polarity`, `Cavity ±r` lossless split, `4b–32f` quantization, $\kappa$/$\lambda$ collapse), and live `BroadcastChannel('bitwave-feed')` triad bridge.
  - **Shared 4-Oscillator 3D Isometric Wavetable Rack (`studio/osc-rack.js`):** Pure 2D-canvas Serum 2 × BitWave wireframe stacks (`OSC 1 +cos Sustain`, `OSC 2 +sin Grain`, `OSC 3 I/Q Overlap`, `OSC 4 −cos Brake`) with mini ADSR silhouettes and 3 rotary arc knobs (`WT POS [SYNC]`, `LEVEL`, `PHASE`) shared across both Studio and Live Synth.
  - **Slide-Over `EXPORT & ARC PAYLOAD` Drawer + Pre-Flight Mastering (`src/engine/mastering.js`):** Keeps the main workspace calm while housing the live 512×512 L2 cover, **MP3 Codec Preview (`96k–320k`, sample-aligned `Solo Artifacts` on STFT)**, **Cover JPEG Stress Check (`Q40/Q65/Q85` + 8× diff + L2 CRC16 verify)**, and **Dither & Bits (`TPDF / Rect`, `Visual > fMax` noise shaping with `−18.7 dB` in-band reduction, `DC Blk`, and 24-LED `Bit Meter`)**.
  - **Unified *Infinite Compassion* Triad Shell (`studio/suite-shell.css` & `suite-nav.js`):** Quiet `Chime · BitWave · ● AllWave` pill + 5-surface switcher (`Studio · Synth · Mic · Source · Poll`) across all five pages (`index.html`, `synth.html`, `live.html`, `source.html`, `consensus.html`), plus fixed real post-synthesis STFT waterfall, `V4` causal bridge ribbon, and Mirror/Camera-Flip controls on `synth.html`.
- **Slice C — Persistent Albums, Drop-to-Expand & Pre-Synthesis Mutators *(Next Iterative Pass)*:**
  - `IndexedDB` persistence + chunked delivery for large photo-album-to-audio collections, drag-reorder clips, cartridge `.mp3` drop-to-expand in Studio, and selective promotion of `salvage/mutators.js`.
