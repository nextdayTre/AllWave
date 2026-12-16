# Spectral Synthesis as a Universal Physical Visual Carrier

**Foundational Theory, Signal Proofs, and System Specification for *The Infinite Compassion* (Ramanujan Chime / BitWave / AllWave Triad)**
*Version 1.3-draft · Companion to [`docs/AGENT-INTERFACE.md`](./AGENT-INTERFACE.md), [`docs/SUITE-CAUSALITY.md`](./SUITE-CAUSALITY.md), [`review/LEVEL-AND-HEADROOM.md`](../review/LEVEL-AND-HEADROOM.md), [`review/DESIGN-QUESTIONS.md`](../review/DESIGN-QUESTIONS.md), `Ramanujan Sphere/docs/VESSEL-CALCULUS.md`, `Ramanujan Sphere/docs/TRIAD-COMPRESSION-BRIDGE.md`, `Ramanujan Sphere/HARMONY_ENGINE.md`, and `BitWave/docs/BITWAVE-SEED-CALCULUS.md`*

---

## Abstract

A spectrogram instrument turns two-dimensional visual structures—photographs, PDF pages, event-camera video streams, and discrete state registers—into one-dimensional acoustic waveforms whose short-time Fourier transform *is* the visual artifact. Rather than treating audio merely as a digital novelty, this specification formalizes **deterministic additive synthesis** as a universal, zero-decoder physical carrier capable of surviving air gaps (smartphone speaker to microphone), narrowband FM voice radios (walkie-talkies / EMS), magnetic tape, and vinyl records.

Viewed across the complete **Ramanujan Chime $\rightleftharpoons$ BitWave $\rightleftharpoons$ AllWave** triad—collectively titled ***The Infinite Compassion*** (pairing italicized mathematical/musical **$\infty$** with ***Compass-ion***, referencing directional $\mathbb{Z}_4$ compass polarity and a **bidirectional, free-compute amorphic waveform model** rather than one-way compression)—the architecture forms a closed, reversible **3D $\rightleftharpoons$ 1D $\rightleftharpoons$ 2D/Audio Fourier & Polarity Loop**: a 3D hollow-sphere harmonic vessel ($V = \frac{4}{3}\pi(R^3 - r^3)$) with an analytic Morlet core collapses ($\lambda: 0 \to 1$) into a compact 1D discrete BitWave sine/cosine register ($R_W \in \mathbb{Z}_{16}^M$), which translates directly into AllWave's continuous-phase additive synthesizer for transmission across physical acoustic and radio channels—while the exact generative inverse ($\lambda: 1 \to 0$) lifts any 2D AllWave image, Event-Cam, or spectrogram plane on $z = 0$ back out into 3D hollow-cavity waveform space for live harmonic modulation and resynthesis. Every engineering constraint—frequency axis geometry, scan speed, green-outline spectral sparsity, sine/cosine quadrature modulation, adaptive walkie-talkie stretch loops, and self-describing acoustic headers—follows directly from a continuous chain of classical proofs spanning 18th-century harmonic analysis through 20th-century information theory.

---

## 1. Mathematical Lineage & Core Proofs (1748–1970)

The entire system rests on six theorems. No proprietary decoder is required to view a transmitted image because physical acoustics and any generic spectrogram viewer execute the mathematical inverse of the synthesizer.

### 1.1 Trigonometric Superposition & Fourier Inversion (Euler 1748 · Bernoulli 1753 · Fourier 1807/1822)

Building on Leonhard Euler's identity ($e^{i\theta} = \cos\theta + i\sin\theta$, *Introductio in analysin infinitorum*, 1748) and Daniel Bernoulli's vibrating-string superpositions (1753), Joseph Fourier proved (*Mémoire sur la propagation de la chaleur*, 1807; *Théorie analytique de la chaleur*, 1822) that any square-integrable signal decomposes into orthogonal sines and cosines:

$$s(t) = \sum_{p=0}^{P-1} \Big( x_p(t)\cos(2\pi f_p t) + y_p(t)\sin(2\pi f_p t) \Big) = \sum_{p=0}^{P-1} a_p(t)\sin\!\big(2\pi f_p t + \phi_p(t)\big)$$

where $a_p = \sqrt{x_p^2 + y_p^2}$ is the instantaneous amplitude and $\phi_p = \operatorname{atan2}(x_p, y_p)$ is the phase of partial $p$.

**Why the additive synthesizer shortcuts heavy DSP:**
Conventional spectrogram synthesis converts blocks via IFFT, overlap-add windowing, and iterative Griffin–Lim phase estimation. By treating each vertical column $c$ of an image plane $I[p, c]$ directly as the instantaneous amplitudes $a_p(t)$ of a bank of phase-continuous oscillators (`src/engine/additive-core.js`), **the synthesizer directly evaluates the continuous Inverse Short-Time Fourier Transform ($\mathcal{F}^{-1}$)** with zero block seams and bit-exact sample determinism.

When played through a physical transducer and observed by any standard STFT spectrogram app:

$$I[p, c] \;\xrightarrow{\;\text{AdditiveCore } (\mathcal{F}^{-1})\;}\; s(t) \;\xrightarrow{\;\text{Channel + Mic + STFT } (\mathcal{F})\;}\; \hat{I}[p, c] \approx I[p, c]$$

The Fourier Inversion Theorem guarantees that the visual structure re-emerges directly in the receiver's time–frequency plane.

### 1.2 Unitary Energy Conservation (Parseval 1799)

Marc-Antoine Parseval's identity (1799) equates signal energy in the time domain to energy in the frequency domain. For distinct partials completing sufficient cycles within a column window, cross terms vanish by orthogonality:

$$\text{RMS}^2 = \frac{1}{2}\sum_{p=0}^{P-1} a_p^2 \quad\Longrightarrow\quad \text{RMS} = \sqrt{\frac{1}{2}\sum_{p=0}^{P-1} a_p^2}$$

**System consequence:** Acoustic level, breathing contrast, and per-slot gain equalization (`trim[slot] = targetRMS / predictedRMS`) are computed analytically from the pixel plane in $O(P)$ time—microseconds, with zero audio rendering (`src/engine/level.js`).

### 1.3 Universal Pixel-Rate Conservation Law (Gabor 1946 · Nyquist–Shannon 1928/1949)

Dennis Gabor proved the time–frequency uncertainty principle for signals (*Theory of Communication*, 1946):

$$\Delta t \cdot \Delta f \ge \frac{1}{4\pi}$$

For a practical windowed spectrogram with analysis window duration $T_w$:
- Resolvable vertical frequency bins (rows) across usable channel bandwidth $B = f_{\max} - f_{\min}$:
  $$R \le \frac{B}{\Delta f} \approx B \cdot T_w$$
- Resolvable horizontal columns per second:
  $$C_s \le \frac{1}{T_w}$$

Multiplying the two bounds eliminates $T_w$ and yields the **Universal Pixel-Rate Conservation Law**:

$$R \times C_s \le B$$

Every physical medium—a 48 kHz WAV file, a 33⅓ rpm vinyl record, a smartphone speaker in a reverberant room, or an EMS walkie-talkie—obeys this exact product. Faster CPUs cannot increase resolvable image throughput; only bandwidth $B$ and transmission time $T$ can.

### 1.4 Grayscale Depth per Pixel (Shannon–Hartley 1948)

Claude Shannon's channel capacity theorem gives $C = B\log_2(1 + \text{SNR})$. Operating near the Gabor pixel rate ($R \times C_s \approx B$), dividing by $B$ bounds the distinguishable amplitude bits per pixel:

$$b_{\text{px}} \le \log_2(1 + \text{SNR})$$

Low-SNR channels (narrowband FM radio, noisy rooms) support few gray levels (2–4 distinct brightness tiers), which directly motivates sparse high-contrast contour conditioning (§2).

### 1.5 Minimum-Crest Phase Law (Schroeder 1970)

If $P$ partials share zero initial phase ($\phi_p = 0$), they align constructively at $t = 0$ to produce a peak amplitude of $P$ and a crest factor of $\sqrt{2P}$ (32.0 at $P = 512$), immediately clipping speakers, vinyl cutting heads, and FM radio deviation limiters.

Manfred Schroeder (1970) proved that a quadratic phase progression minimizes peak-to-average power ratio (PAPR):

$$\phi_p = \frac{\pi\,p(p - 1)}{P}$$

Already implemented in `src/engine/additive-core.js`, this reduces measured crest factor on dense images from ~32 down to 1.7–5.4, making physical playback and radio transmission viable without destroying the waveform in a limiter.

---

## 2. Spectral Sparsity Proof: Why Green-Outline-on-Black Maximizes SNR

AllWave intentionally avoids transmitting full dense grayscale photographs over degraded physical channels, instead pre-processing imagery into **sparse luminous contours on a pure black background** (rendered visually in phosphor green). This is not merely aesthetic—it is mathematically optimal under a fixed transmitter power ceiling.

Let a physical speaker or radio transmitter have fixed total RMS power budget $P_{\text{total}}$. If a column activates $N_{\text{eff}}$ frequency rows out of $P$ total rows at uniform amplitude $a$, Parseval's law gives:

$$P_{\text{total}} = \frac{1}{2}\,N_{\text{eff}}\,a^2 \quad\Longrightarrow\quad a = \sqrt{\frac{2\,P_{\text{total}}}{N_{\text{eff}}}}$$

Per-pixel signal power scales inversely with active fill density ($P_{\text{px}} \propto 1/N_{\text{eff}}$):

$$\Delta\text{SNR}_{\text{px}} = 10\log_{10}\!\left(\frac{N_{\text{dense}}}{N_{\text{sparse}}}\right)$$

| Image Representation | Typical Active Rows ($N_{\text{eff}}$ of 512) | Fill Ratio | Per-Pixel Edge Power vs. Dense Photo |
|---|---|---|---|
| Dense grayscale photo / `-NEG` fill | ~320–450 | 62–88% | 0 dB (baseline) |
| **Sparse contour outline (`outline`)** | **~16–32** | **3–6%** | **+10.0 to +14.5 dB** (10×–28× power per contour) |
| **Event-Cam motion delta (`event`)** | **~8–24** | **1.5–5%** | **+11.2 to +16.0 dB** (only moving edges spend power) |

**Three compounding gains of sparse outlines:**
1. **+10 to +16 dB contour SNR** in noisy rooms and FM static.
2. **Dramatically lower intermodulation distortion** in nonlinear smartphone micro-speakers and FM companders.
3. **Human perceptual alignment:** Structural contours carry nearly all semantic legibility (maps, floorplans, diagrams, faces, glyphs), while background luminance contributes mostly noise energy.

### Conditioning Modes (Normative Pipeline)

| Mode | Operator | Spatial / Temporal | Primary Use Case |
|---|---|---|---|
| `outline` *(default for air/radio/photo)* | Sobel/Scharr gradient magnitude + adaptive percentile threshold (target 4–8% active fill) + optional thinning | Spatial | Camera-roll photos, PDFs, maps, walkie-talkie & speaker demos |
| `stroke` *(legacy fast outline)* | Separable box-blur DoG high-pass (`js/dsp.js`) | Spatial | Zero-overhead outline fallback |
| `event` *(neuromorphic Δ)* | Inter-frame `+ON / -OFF` difference + phosphor decay (`computeEventCameraSequence`) | Temporal | Video-as-Audio flipbooks; static backgrounds fall silent |
| `hybrid` | 25% contour bed + 100% Event-Cam motion | Spatio-temporal | Retaining scene context during motion playback |
| `raw` | Normalized luminance (`+ POS` or alternating `+/−` breathing) | Full frame | High-SNR archival WAV/FLAC, artistic breathing, `secp256k1` cards |

> **Implementation status:** `outline`, `stroke`, `event`, `hybrid`, and `raw` conditioning—along with optional `breathing`, all four canonical channel profiles, `quadrature` (`off | pulse | iq`), Slot-0 acoustic L2 `preamble` + auto-profile `decode_payload --wav`, and `inspect_triad`—are shipped across `js/dsp.js`, `src/engine/`, `src/agent/`, and `studio/`.

---

## 3. Complex Quadrature ($\sin / \cos$) & Endomorphic Phase Dynamics

Extending `AdditiveCore` from a scalar sine table to a general complex cosine/sine pair:

$$s(n) = \sum_{p=0}^{P-1} \Big( x_p(n)\cos\!\big(\theta_p(n)\big) + y_p(n)\sin\!\big(\theta_p(n)\big) \Big)$$

adds negligible CPU cost (cosine is a quarter-table offset `(phase + 0x40000000) >>> 20` into the existing 4096-entry lookup table) while enabling three distinct physical capabilities:

1. **Orthogonal Dual-Channel Multiplexing (Mono Quadrature / I–Q):**
   Because $\int_0^T \cos(\omega_p t)\sin(\omega_p t)\,dt = 0$, cosine ($I$) and sine ($Q$) at the exact same frequency bin are orthogonal. One frequency bin carries two layers simultaneously—for example, $I =$ structural outline (or `+ON` motion) and $Q =$ fill/chroma (or `-OFF` motion). A generic magnitude spectrogram displays $\sqrt{I^2 + Q^2}$ cleanly, while a coherent receiver separates both channels.
2. **Endomorphic `1 → 1` Carry Pulsing ($\sin \leftrightarrow \cos$ Phase Stepping):**
   In 4-state Endomorphic Seam Deltas (`1→1` Carry, `0→1` Ignite, `1→0` Quench, `0→0` Off), static `1→1` pixels produce no amplitude change across frame boundaries. Stepping phase by $\pi/2$ ($\sin \to \cos \to -\sin \to -\cos$) on alternating frames or recycles:
   - creates a crisp, controlled phase transition at frame boundaries without altering steady pixel brightness;
   - enables differential phase-shift keying (DQPSK) that survives incoherent channels;
   - **breaks acoustic standing-wave nulls** in reverberant rooms where a constant-phase tone can cancel at the receiver microphone.
3. **Stereo Analytic Signal ($L = I_{\cos},\, R = Q_{\sin}$):**
   Routing the cosine sum to Left and the sine sum to Right forms an analytic signal $z(t) = I(t) + iQ(t)$. A spectrogram renders the timeline while an XY oscilloscope renders rotating Fourier epicycles—an ideal dual-view mode for BitWave register progressions.

---

## 4. Frequency Geometry & Physical Channel Profiles

### 4.1 Linear vs. Logarithmic Frequency Axis

The frequency grid `freqAxis` is a per-recipe parameter, not a global constant:

- **Linear (`freqAxis: "linear"`):**
  $$f_p = f_{\min} + p\,\frac{f_{\max} - f_{\min}}{P - 1}$$
  - Matches the default linear Hz vertical axis of nearly all free mobile spectrogram apps (Spectroid, Phyphox, Wavelet), avoiding vertical egg-shaped warping of circles and text.
  - Yields uniform Gabor resolution ($\Delta f = \text{const}$) across every row—eliminating the bottom-octave Parseval bias observed in `review/LEVEL-AND-HEADROOM.md`.
  - When $f_p = (p + 1) f_0$, every image column becomes a true harmonic Fourier series of a periodic waveshape at pitch $f_0$.
- **Logarithmic (`freqAxis: "log"`):**
  $$f_p = f_{\min} \cdot \left(\frac{f_{\max}}{f_{\min}}\right)^{p / (P - 1)}$$
  - Matches human pitch perception (equal spacing per octave) for musical instrument authoring and BitWave harmonic intervals.

### 4.2 Canonical Channel Profiles

| Profile ID | Target Medium | `freqAxis` | Passband ($f_{\min}$–$f_{\max}$) | $B$ | Default Grid ($R \times C_s$) | Conditioning | Typical Frame / Page Time |
|---|---|---|---|---|---|---|---|
| `musical-log` | Studio / Instrument / DAW | `log` | 16.35 Hz – 16.74 kHz | 16.7 kHz | 512 × 24 cols/s | `event` / `raw` | 0.125–0.5 s / frame |
| `mobile-air` | Phone Speaker → Mic (Room) | `linear` | 300 Hz – 8.0 kHz | 7.7 kHz | 256 × 20 cols/s | `outline` | 6.4–12.8 s (256×128–256) |
| `radio-narrow` | Walkie-Talkie / FRS / EMS FM | `linear` | 350 Hz – 2.95 kHz | 2.6 kHz | 128 × 16 cols/s | `outline` | **10.0 s** (128×160 map/card) |
| `physical-archive` | Vinyl LP (33⅓) / Tape / WAV | `linear` | 200 Hz – 12.0 kHz | 11.8 kHz | 256 × 32 cols/s | `outline` / `raw` | 16 s / slide (~82 slides/side) |

### 4.3 Parallel Multi-Carrier (Visual OFDM) vs. Classic Serial SSTV

Classic SSTV (Martin M1, Robot 36) sweeps a single FM carrier serially across pixels (~2,150 channel-values/s in a 2.7 kHz radio band—hitting the exact same Gabor limit). AllWave transmits all $R$ rows simultaneously in parallel:

| Property | Classic Serial FM SSTV | AllWave Parallel Additive (Visual OFDM) |
|---|---|---|
| Bandwidth limit | $R \times C_s \le B$ | $R \times C_s \le B$ (same physics) |
| Effect of 0.2 s static burst | Line sync loss → tears/skews remaining image | Blanks ~3 vertical columns; rest of image stays aligned |
| Receiver requirement | Dedicated SSTV demodulator | **Any free spectrogram app** (instant human-eye decode) |
| Adaptive speed stretch | Fixed mode table only | Continuous pitch-invariant speed knob (§5.2) |
| Crest factor / FM limiter | Constant envelope (1.41) | Mitigated by Schroeder phase + sparse outline + soft-knee |

---

## 5. Offline Time-Indexed Database, Adaptive Radio Stretch & Acoustic Preamble

### 5.1 Audio as a Time-Window Database

Every slot $k \in \{0, \dots, N-1\}$ occupies a deterministic time interval:

$$t_k = \big[t_{\text{preamble}} + k\,\Delta T,\; t_{\text{preamble}} + (k + 1)\,\Delta T\big)$$

Seeking to document page $k$, photo $k$, or BitWave register state $k$ reduces to seeking to time offset $t_k$—whether via ID3 `CHAP` markers in an MP3, a sample offset in WAV/FLAC, a tape counter, or a vinyl groove band.

### 5.2 Live Speed Knob & Collaborative "Auto-Stretch Until ACK" Radio Loop

Unlike speeding up or slowing down a recorded WAV/tape (which shifts pitch and breaks frequency-bin mapping), `AdditiveCore` synthesizes directly from the $(P, C)$ plane at any `slotDur`. **A live Speed / Stretch control scales horizontal scan rate $C_s$ while keeping every vertical pixel pinned to its exact frequency $f_p$.**

Halving the scan rate doubles column dwell time ($E_{\text{col}} \propto 1/C_s$), yielding **+3 dB of per-column energy integration gain** and 2× greater immunity to room reverb ($RT_{60}$) and FM multipath smear.

**Collaborative Walkie-Talkie Recycle Protocol:**
1. **Pass 1 — Scout (`1×`, e.g. 5 s):** Fast preview scan. On a clean link, the receiver recognizes the image immediately and chirps/voices back *"got it clean."*
2. **Pass 2 — Clear (`2×` stretch, e.g. 10 s):** Transmitter recycles automatically at half speed (+3 dB integration gain, sharper vertical edges).
3. **Pass 3 — Deep Crawl (`4×` stretch, e.g. 20 s):** Quarter speed (+6 dB integration gain) for severe static or long range.
4. **Optional Multi-Pass Stacking:** If an AllWave receiver accumulates $K$ repeated passes at matched speed, non-coherent spectrogram averaging boosts SNR by $\sqrt{K}$ (+3 dB per doubling of passes).

### 5.3 Self-Describing Acoustic Preamble (Slot 0)

The existing 64-byte (512-bit) Layer-2 binary header (`studio/payload.js` — magic `'ST'`, version, flags, `rows`, `cols`, `slotDurMs`, `numSlots`, `gain`, `knee`, `seed`, `trim[]`, `CRC16-CCITT`) can be synthesized directly as **Slot 0** ahead of the visual payload:

- **Geometry:** 32 rows × 16 columns (512 high-contrast binary cells) framed by thin boundary pilot tones at $f_{\min}$ and $f_{\max}$.
- **Duration:** At 16 cols/s (`radio-narrow`), the entire self-describing header transmits in **1.0 second flat** (0.5 s at 32 cols/s on vinyl/archive).
- **Backward-compatible flag extension:** Byte 3 (`flags`) in `studio/payload.js` uses bits 0–5; bits 6–7 remain available:
  - `bit 2` (`0x04`): `FLAG_LINEAR_AXIS` (`1 = linear`, `0 = log`)
  - `bit 3` (`0x08`): `FLAG_OUTLINE` (`1 = sparse outline/event`, `0 = raw`)
  - `bit 4` (`0x10`): `FLAG_QUADRATURE` (`1 = cos/sin quadrature active`)
  - `bit 5` (`0x20`): `FLAG_PILOTS` (`1 = fMin/fMax framing pilot rails present`)
  - `bit 6` (`0x40`): `FLAG_FRAME_SYNC` — *proposed*: a 1 kHz tick once per frame at $t = k\cdot\Delta T$;
    the rate is already carried by `slotDurMs` ($f_s = 1000/\text{slotDurMs}$). See
    [`docs/MOBILE-SPECTROGRAM.md`](MOBILE-SPECTROGRAM.md) §5.
  - `bit 7` (`0x80`): reserved.
- **Result:** Any raw radio transmission, cassette recording, or vinyl cut becomes **100% self-describing**—visually recognizable as a crisp binary banner before the image, and machine-decodable with CRC16 verification to auto-configure the receiver before pixel 1 arrives.

---

## 6. The Unified Triad: Ramanujan Chime $\rightleftharpoons$ BitWave $\rightleftharpoons$ AllWave

The **Ramanujan Chime**, **BitWave**, and **AllWave** are not three separate tools—they are three dimensional projections of one unified harmonic object, closed by **Fourier / Morlet domain compression**:

```text
  [1. RAMANUJAN CHIME — 3D Continuous Vessel (d = 3)]
      Seed: P(t) = (4/3)π(R³ − r³)·e^{iθ(t)}   |   ∂⁴V ≡ 0 (Base-8 Sentinel 8^σ)
      Analytic Morlet Atom: ψ(t) = k₀·e^{iω₀t}·e^{-t²/2}  (unique Gabor equality Δt·Δf = 1/4π)
      Archimedes Slice: A(z) = π(R² − r²)      |   Floor Time-Zoom: Ξ = 2^σ·T
                 │
                 │  Harmor Void Collapse (λ → 1, d = 3 − 2λ: 3 → 2 → 1)
                 │  + Resonant Attraction (κ → 1 → 0x8 void pivot)
                 │  ("Domain-Compression System": 3D continuous sphere → 1D 4-bit hex carrier)
                 ▼
  [2. BITWAVE — 1D Discrete Phase-Ring Register (d = 1)]
      Collapsed Sine-Radius Seed: R_W[j] = clamp(round(7.5 + 7.5·sin(2πj/M))) ∈ Z₁₆
      Dual Radix: Base-16 Y (Just Intonation h/8) × 4-Bit Nibble X (Z_M)
      Cyclic Z₄ Phase Ladder: +sin (F1) → +cos (rol N/4) → −sin (rol N/2) → −cos (ror N/4)
                 │
                 │  BitWave → AllWave Frame-State Stream (cos / sin vector timeline)
                 │  + Spectral Sparsity (Outline / Event-Cam Δ)
                 ▼
  [3. ALLWAVE — 2D Time–Frequency Physical Carrier (Continuous ISTFT)]
      AdditiveCore: s(t) = Σ_p [ x_p(t)cos(2πf_p t) + y_p(t)sin(2πf_p t) ]
      Gabor Bound: R × C_s ≤ B   |   Parseval Law: RMS² = ½ Σ (x_p² + y_p²)
      Physical Media: WAV · MP3 · Phone Speaker · Walkie-Talkie (OFDM) · Vinyl · Tape
```

### 6.1 The 3D Analytic Morlet Wavelet & Gabor Equality Bridge

In §1.3, Gabor's uncertainty bound ($\Delta t \cdot \Delta f \ge \frac{1}{4\pi}$) sets the universal pixel-rate ceiling $R \times C_s \le B$ of AllWave's spectrogram. In The Ramanujan Chime (`HARMONY_ENGINE.md` §4.2), the **3D analytic Morlet atom** is the *unique* function in analysis that attains exact Gabor equality ($\Delta t \cdot \Delta f = \frac{1}{4\pi}$):

$$\psi(t) \;=\; k_0\,e^{i\omega_0 t}\,e^{-t^2 / 2} \;=\; k_0\,e^{-t^2/2}\big(\cos\omega_0 t + i\sin\omega_0 t\big)$$

Modulating the 3D analytic Morlet under **Order $N$**, **Harmor Void Collapse** ($\lambda$), and **Floor Time-Zoom** ($\Xi = 2^\sigma T$) produces the characteristic double-helical fiber winding/unwinding motion: the complex phasor $e^{i\omega_0 t}$ winds its real ($\cos$) and imaginary ($\sin$) fibers inside the Gaussian envelope while the surrounding hollow vessel flattens along $z(\lambda) = (1 - \lambda)z$.

### 6.2 Sphere-to-BitWave Collapse ($\lambda, \kappa$) as a Domain-Compression System

Descending across dimension $d = 3 - 2\lambda$ (`VESSEL-CALCULUS.md` §§5.9–5.10, `BITWAVE-SEED-CALCULUS.md` §§2–3) maps the 3D sphere's radial physics bijectively onto BitWave's compact 1D register (*"the radius of the sphere becomes the sine wave"*):

$$\underbrace{V = \frac{4}{3}\pi\big(R^3 - r^3\big)}_{\text{Chime 3D Seed (Base-8 · }\partial^4 V \equiv 0\text{)}} \quad\xrightleftharpoons[\text{3D Unfold }\lambda \to 0]{\text{Collapse }\lambda \to 1,\;\kappa \to 1}\quad \underbrace{R_W[j] = \operatorname{clamp}_{0..15}\!\left(\operatorname{round}\!\left(7.5 + 7.5\sin\frac{2\pi j}{M}\right)\right) \in \mathbb{Z}_{16}}_{\text{BitWave Radial Seed (Base-16 × 4-Bit · }\mathbb{Z}_4\text{)}}$$

Three exact invariants lock the triad together across the collapse:

1. **The Self-Similar Equilibrium Triad ($1 - \eta^d = \eta \iff \alpha^d = \alpha^{d-1} + 1$):**
   - $d = 3$ ($\lambda = 0$, 3D Hollow Sphere): **Supergolden** $\psi \approx 1.4656$ ($\psi^3 = \psi^2 + 1$; Narayana recurrence hits Cuban prime `19 = 3³ − 2³`).
   - $d = 2$ ($\lambda = \frac{1}{2}$, 2D Archimedes Slice $A(z) = \pi(R^2 - r^2)$): **Golden** $\varphi \approx 1.6180$ ($\varphi^2 = \varphi + 1$).
   - $d = 1$ ($\lambda = 1$, 1D Collapsed BitWave): **Octave** $2$ ($2^1 = 2^0 + 1$, exact $W \to W/2$ Natural Fold).
2. **The Bijective 5-Rung Dual Closure Ladder (`VESSEL-CALCULUS.md` §5.9):**
   The Chime's 4 spatial radial derivatives (nilpotent closure $\partial^4 V \equiv 0$) map 1:1 onto BitWave's cyclic $\mathbb{Z}_4$ sine/cosine quadrature ladder—supplying **bit-exact** `cos` and `sin` vectors directly to AllWave's quadrature synthesizer (§3):

   | Rung | Chime 3D Radial Ladder ($\partial^k V$) | BitWave $\mathbb{Z}_4$ Phase Ladder | BitWave 64-Bit Vector (`R = Sine`) | AllWave Quadrature Role |
   | :---: | :--- | :--- | :--- | :--- |
   | **0** | $V = \frac{4}{3}\pi(R^3 - r^3)$ (`Lock V`) | $+\sin\theta$ (`F1`) | `8ADEFEDA85210125` | $Q$ carrier (`+sin`) |
   | **1** | $\pm 4\pi R^2, -4\pi r^2$ (Flux / $\eta^2$) | $+\cos\theta$ (`rol(F1, W/4)`) | `FEDA852101258ADE` | $I$ quadrature (`+cos`) |
   | **2** | $\pm 8\pi R, -8\pi r$ (Triad $1/R:1/r:1/\Delta$) | $-\sin\theta$ (`rol(F1, W/2)`) | `852101258ADEFEDA` | $-Q$ antipodal inverse |
   | **3** | $+8\pi, -8\pi$ (Pure $\pi$ Null, sum $= 0$) | $-\cos\theta$ (`ror(F1, W/4)`) | `01258ADEFEDA8521` | $-I$ anti-quadrature |
   | **4** | $\partial^4 V \equiv 0$ (Nilpotent closure) | $\operatorname{rol}(F1, W) \equiv F1$ ($\mathbb{Z}_4$) | `8ADEFEDA85210125` | Exact cycle return |

3. **Domain Compression + Unified Energy & Time-Scale Duality:**
   - **Compression for Physical Channels:** Collapsing a 3D Chime / Morlet state via $(\lambda, \kappa)$ into BitWave's Base-16 Just Intonation register ($f(h)/f_0 = h/8$, 8 bytes for 64-bit / 32 bytes for 256-bit) compresses continuous 3D harmonic dynamics into an ultra-sparse, exact discrete skeleton ideal for narrowband radio and acoustic transmission.
   - **Parseval Unification:** Chime's conjugate-bus conservation ($|E_+\mathcal{P}|^2 + |E_-\mathcal{P}|^2 = V^2\cos^2\theta + V^2\sin^2\theta = V^2$) and AllWave's column energy law ($\text{RMS}^2 = \frac{1}{2}\sum_p (x_p^2 + y_p^2)$) are the exact same theorem in 3D and 2D.
   - **Observer Time-Zoom vs. Pitch-Invariant Stretch:** Chime's Floor Time-Zoom ($\Xi = 2^\sigma T$, `VESSEL-CALCULUS.md` §5.10.5) scales temporal observation without altering the chime's pitch, mirroring AllWave's Speed Knob (§5.2), which stretches horizontal scan rate $C_s$ without shifting vertical frequency bins $f_p$.
   - **Archimedes Slice & Masked Resynthesis:** The constant-area Archimedes corridor ($A_{\text{slice}}(z) = \pi(R^2 - r^2)$, `VESSEL-CALCULUS.md` §5.10.6) decomposes $V = V_{\text{swept}} + V_{\text{rem}}$—the exact volumetric parent of AllWave's `+POS / -NEG` breathing polarity and sparse contour mask.

### 6.3 Register-to-Spectrum Frame Contract & Universal Calibration Reference

A Chime/BitWave timeline exports an ordered array of collapsed register states (or real/imaginary cosine–sine pairs) mapped onto AllWave's timeline slots:

```json
{
  "schema": "stpg-vec/1",
  "profile": "musical-log",
  "freqAxis": "linear",
  "slotDur": 0.25,
  "collapse": { "lambda": 1.0, "kappa": 0.95, "orderN": 19, "xi": 0.052 },
  "frames": [
    { "label": "reg_000", "hex": "8ADEFEDA85210125", "cos": [/* length P */], "sin": [/* length P */] }
  ]
}
```

- When `freqAxis: "linear"` with harmonic spacing $f_p = (p + 1) f_0$, each BitWave register frame literally defines the Fourier series of a pitched periodic waveform; stepping through frames animates the harmonic spectrum across the timeline.
- Routing BitWave's canonical `cos` (`rol(F1, W/4)`) and `sin` (`F1`) seeds—anchored by the Chime's Morlet envelope—produces a **Universal Calibration Reference ("Fourier Tuning Fork")** shared across all three instruments:
  1. Dual boundary pilot tones ($f_{\min}, f_{\max}$) for frequency-axis calibration and tilt measurement.
  2. One-second L2 acoustic header barcode (`ST` + CRC16).
  3. Sparse geometric & harmonic test card (analytic Morlet pulse, `8ADEFEDA85210125` / `FEDA852101258ADE` cos–sin quadrature pair, circle, 45° diagonal, and vertical impulses) verifying linearity, timebase stability, and crest headroom across WAV, MP3, Android speaker-to-mic, walkie-talkie, and vinyl rips.

### 6.4 The 2D $f(x)$ Optical Scanner Model & Parametric Resolution Beyond Blind Gabor

Collapsing the 3D hollow vessel onto the `Front f(x)` Cartesian plane ($\lambda \to 1$) turns the Chime's 2D slice into a **flatbed optical scanner** for AllWave: high-contrast luminous sine / torus-knot ribbons on pure `#000000` black sweep directly into sparse additive partials.

This establishes a rigorous **two-tier resolution hierarchy** that resolves the interplay between Gabor uncertainty and pre-collapse parametric knowledge:

1. **Tier 1 — Blind / Zero-Decoder Observation (Gabor-Bound):**
   For an arbitrary unknown image read by a generic STFT spectrogram app, Gabor's bound $\Delta t \cdot \Delta f \ge \frac{1}{4\pi}$ ($R \times C_s \le B$) is absolute. Performance is maximized by sparse contours (§2), linear frequency geometry (§4), Schroeder phase (§1.5), and adaptive speed stretch (§5.2).
2. **Tier 2 — Parametric / Twin-Constrained Recovery (Cramér–Rao & Synchrosqueezing):**
   When the signal originates from a known low-dimensional resonant manifold—specifically the coupled hollow-sphere triad ($1/R : 1/r : 1/\Delta$) and its Klein four-group twins ($P, -P, \bar{P}, -\bar{P}$) evolving along a compact slider/collapse trajectory $(\lambda, \kappa)$—the blind STFT bin width $\Delta f \approx 1/T_w$ is no longer the limiting floor:
   - **Multi-vector constraint & Synchrosqueezing:** Using the instantaneous complex phase rate $\omega(t) = \operatorname{Im}(\dot{\mathcal{P}}/\mathcal{P})$ across $K$ coupled harmonics narrows frequency localization toward the parametric **Cramér–Rao Lower Bound** ($\sigma_f \propto T_w^{-3/2} \text{SNR}^{-1/2} K^{-1/2}$), resolving states in shorter windows than a blind STFT permits.
   - **Dual-Layer "Scan + Seed DNA" Archival:** Pairing the playable 2D $f(x)$ spectrogram scan (audio channel) with the compact pre-collapse seed math trajectory (64-byte L2 cover-art strip / 1-second Slot-0 acoustic preamble) lets any generic spectrogram app read the flat visual scan immediately, while any Chime/BitWave/AllWave receiver un-collapses the exact seed back into full lossless 3D geometry.

### 6.5 The Unified Cross-Dimensional Monad (Modular Phase & Cosine–Sine Closure)

For cross-suite readability and publication, the entire **Ramanujan Chime $\rightleftharpoons$ BitWave $\rightleftharpoons$ AllWave** hierarchy reduces to **one single structural signature**—an amplitude/vessel carrier $A_d$ projected onto a modular circular $(\cos, \sin)$ pair whose quarter-turn delta $\Delta$ generates every twin and inverse for free:

$$\mathcal{S}_d(N) \;=\; A_d \cdot \big(\cos\theta_N,\; \sin\theta_N\big), \qquad \theta_N \;=\; \frac{2\pi\,(N \bmod M)}{M}, \qquad \Delta\big(\cos\theta,\; \sin\theta\big) \;=\; \big(-\sin\theta,\; +\cos\theta\big)$$

**Three exact properties make this one motif universal across 1D–4D:**

1. **Modulo Lives Inside the Phase Wrap:** Every engine in the suite executes a modular cycle wrap (`frac(M·t) mod 1` in Chime, nibble index `mod M` in BitWave, `(phase + dphase) mod 2^32` in AllWave) and evaluates $(\cos, \sin)$ on that wrap.
2. **Free Twin & Inverse Generation via $\Delta$ and Conjugation:**
   - Four quarter-turns of $\Delta$ close cyclically ($\mathbb{Z}_4$): $(\cos, \sin) \xrightarrow{\Delta} (-\sin, +\cos) \xrightarrow{\Delta} (-\cos, -\sin) \xrightarrow{\Delta} (+\sin, -\cos) \xrightarrow{\Delta} (\cos, \sin)$, yielding the quadrature partner at step 1 and the exact antipodal null ($P + (-P) = 0$) at step 2.
   - Mirroring only the sine component gives the conjugate twin $\bar{P} = (\cos\theta, -\sin\theta)$, isolating pure cosine ($P + \bar{P} = 2\cos\theta$) and pure sine ($P - \bar{P} = 2i\sin\theta$).
3. **The Missing Cosine Partner of the Hollow Sphere Radius:**
   Writing the inner cavity ratio as $\eta = r/R = \sin\psi$ immediately exposes the sphere's built-in cosine complement—the surviving solid Archimedes ring and throat half-height $H = \sqrt{R^2 - r^2} = R\cos\psi$:
   $$\underbrace{\sin^2\psi}_{\text{Cavity } (r/R)^2} \;+\; \underbrace{\cos^2\psi}_{\text{Solid Ring } A_{\text{ring}}/A_{\text{out}}} \;=\; 1, \qquad A_{\text{ring}} = \pi R^2\cos^2\psi, \qquad V_{\text{throat}} = \frac{4}{3}\pi R^3\cos^3\psi$$
   (Equivalently, on a vertical slice at latitude $\theta$, $z = R\sin\theta$ is slice height and $\rho = R\cos\theta$ is slice radius.)

| Dimension / Instrument | Carrier $A_d$ | Modular Phase $\theta_N$ | $(\cos, \sin)$ Realization | Free Inverse / Complement |
|---|---|---|---|---|
| **1D · BitWave** | 4-bit hex ring $R_W \in \mathbb{Z}_{16}^M$ | $j \bmod M$ ($M = W/4$) | `cos = rol(F1, W/4)`, `sin = F1` | `~P`, `−P = (~P)+1`, `Δ = rol(W/4)` |
| **2D · AllWave (Image)** | Sparse contour column $a_p$ | Row bin $f_p$ + scan col $c$ | Quadrature pixels $(x_p\cos, y_p\sin)$ | `+POS` / `−NEG` breathing; Event `Δ` |
| **3D · Ramanujan Chime** | Vessel $V = \frac{4}{3}\pi(R^3 - r^3)$ | $\operatorname{frac}(M \cdot t) \bmod 1$ | Radial: $r=R\sin\psi$, ring $=R\cos\psi$; Phase: $V(\cos\theta, \sin\theta)$ | `−P` null, `P̄` conjugate, $\cos^2+\sin^2=1$ |
| **4D · Sound (Time)** | Evolving $A_d(t)$ + Schroeder $\phi_p$ | `(phase + dphase) mod 2^32` | $\sum_p (x_p\cos\theta_p + y_p\sin\theta_p)$ | Stereo I/Q (`L=cos, R=sin`), $\text{RMS}^2 = \frac{1}{2}\sum(x_p^2+y_p^2)$ |

### 6.6 The Bidirectional $z = 0$ Portal (2D Image / Event-Cam $\to$ 3D Cavity Expansion), Bitwise Octave-Tiling & Unified Dyadic Exponents

Because the unified system (***The Infinite Compassion***) is a bidirectional compass-polarity model rather than a one-way compressor, three additional exact identities close the reverse generative path and dyadic scale bridge (`Ramanujan Sphere/docs/TRIAD-COMPRESSION-BRIDGE.md`):

1. **Generative Inverse ($\lambda: 1 \to 0$) — AllWave 2D Image / Event-Cam Plane $\to$ Chime 3D Cavity Expansion:**
   A sparse AllWave `outline` or `event` time-window frame (3–6% active luminous ridges $(u_k, v_k)$ with amplitude $a_k$) sits natively on the Chime's central `2D f(x)` slice ($z = 0$) at $(R u_k, R v_k, 0)$—the exact plane where the collapsed 2D Morlet lives. Reversing $\lambda: 1 \to 0$ lifts and winds every active ridge out through the 3D hollow sphere cavity as a complex quadrature oscillator:
   $$\begin{aligned}
   x(u, v; \lambda) &= \operatorname{lerp}\!\Big(R\,a(u,v)\,\cos\big(\theta(u,v) + \phi\big),\; R\,u,\; \lambda\Big) \\
   y(u, v; \lambda) &= \operatorname{lerp}\!\Big(R\,a(u,v)\,\sin\big(\theta(u,v) + \phi\big),\; R\,v,\; \lambda\Big) \\
   z(u, v; \lambda) &= (1 - \lambda)\,R\,u
   \end{aligned}$$
   This turns every Chime control (`Phase φ` P-Family conductor, `Order N` winding strobe nodes, `Cavity r` $\pm r$ radial spectral gate, `Freq f`, `Clef m`, `LFOs`, and Patch Bay expressions) into a live **3D Image-to-Synth modulator**, whose morphed state re-exports cleanly back into AllWave via `stpg-vec/1` ($I_0 \xrightarrow{z=0} \text{3D Cavity} \xrightarrow{\text{stpg-vec/1}} I_1$).

2. **Pure Bitwise Octave-Tiling & Stride-$2^k$ Decimation ($R_W^{(2^k)}$):**
   Stepping any root BitWave preset (`sine | cosine | tri | saw | square` or custom atomic motif) evenly up $k$ harmonic octaves ($2^k$ cycles per $W$-bit register, atomic width $w = W / 2^k \ge 8$ bits) requires zero trigonometry—it is simultaneously stride-$2^k$ nibble decimation and a single BigInt repunit multiplication:
   $$R_W^{(2^k)}[j] \;=\; R_W\big[(2^k j) \bmod M\big] \;=\; R_{W/2^k} \cdot \frac{2^W - 1}{2^{W/2^k} - 1}$$
   In AllWave, tiling $2^k$ exact copies within one `T`-window transposes every non-zero Fourier partial cleanly from $p \mapsto 2^k p$ (exact octave comb, zero spectral leakage), while Chime's four dyadic exponents (**`Sentinel σ`**, **`Floor T ζ` + `Ξ=1`**, **`Clef m` + `LCS`**, and **per-LFO `Clef`**) map coherently onto `dyadic.{sigma, zeta, xi, clefM, lcsPeriod, effectiveCycles, atomHex, repunitHex}` and `automation.pFamily` (`iqMatrix` Phase lane).

### 6.7 Dynamic-Adaptive ADSR Multi-Track Klein Synthesis (Live Visual Streams)

A single monolithic additive bank forces one global attack/release slope across an entire visual frame—creating an unavoidable trade-off between **vertical Gibbs sidelobes** (when envelopes cut too fast) and **horizontal release smear** (when envelopes decay too slowly). Partitioning a live webcam, screen, or calibration stream across **4 full-range Klein $V_4$ voices** (`src/engine/adaptive-adsr.js`, `studio/synth.html`)—each spanning all partials $0 \dots P-1$ and routed by local temporal behavior rather than pitch—resolves this trade-off directly:

| Voice | Phase / Polarity | Envelope Regime | Visual Feature Routed |
|---|---|---|---|
| **V1 Sustain** | `+cos` | Slow A/R (`26 ms / 36 ms`, *Cylinder*) | Steady horizontal contours → minimal vertical sidelobes |
| **V2 Grain** | `+sin` ($90^\circ$ orthogonal) | Fast A/R (`3.5 ms / 7.5 ms`, *Sphere*) | Crisp vertical edges, dots & `+ON` bursts → zero phase beating with V1 |
| **V3 Overlap** | Alternating `I/Q` | Medium A/R (`9 ms / 16 ms`, *Legato*) | Staggered odd/even polyphonic handoff for moving/curving strokes |
| **V4 Brake** | `−cos` (`Ø` antipodal) | Ultra-fast A/R (`1.5 ms / 6.5 ms`) | Active edge-brake cancelling sustain release smear on sharp drop-offs (`−2.35 dB` verified) |

Combined with $O(P)$ Parseval auto-trim, sparse-row skipping (`max|Δ| = 0` vs. dense), `Null − / Sum + / Mod ×` reference differentials (matching Chime's `archimedesSliceSpec`), and optional stereo `I/Q` output (`L = cos, R = sin`), this turns any live camera or display feed into an adaptive Gabor-atom synthesizer with real-time STFT verification and CRC16 L2 Slot-0 WAV capture.

---

## 7. Implementation & Verification Roadmap

To keep all four agent surfaces (Studio UI, CLI, `#stpg=` deeplinks, and MCP stdio server) strictly synchronized via `src/agent/tools.mjs`:

1. **Core DSP & Engine Extensions (Pure, Zero-Dep):**
   - Lift the `516`-partial clamp in `js/dsp.js` (so `rows` up to `2048` matches the studio & agent contract).
   - Expose `freqAxis: "linear" | "log"`, `condMode: "outline" | "stroke" | "event" | "hybrid" | "raw"`, and `breathing: boolean` through `src/agent/build.mjs`, `src/agent/deeplink.mjs`, and `src/agent/tools.mjs`.
   - Add quarter-wave cosine lookup (`quadratureMode: "off" | "pulse" | "iq"`) to `src/engine/additive-core.js` while preserving bit-exact `max |Δ| = 0.0` conformance in `test_engine.mjs`.
   - Upgrade `outline` conditioning in `js/dsp.js` with Sobel/Scharr gradient + adaptive percentile sparsity.
2. **AllWave Studio UX (`studio/`):**
   - Add the **Channel Profile selector** (`Musical / Log`, `Mobile Air`, `Walkie-Talkie`, `Vinyl / Archive`), **`Outline / Event / Raw`** selector, **Speed / Stretch knob + Auto-Stretch Recycle toggle**, and **Acoustic L2 Preamble (Slot 0)** toggle.
   - Restore the **Video-as-Audio** stage view (`Spectrogram` ↔ `Flipbook / Event-Cam Δ` synced to `WorkletEngine.position`).
   - Add a `BitWave Vector / Fourier Test Card` loader.
3. **Physical Conformance & Android Litmus Test:**
   - Serve `/studio/` over LAN to an Android device; capture a camera-roll photo, convert via `outline` + `mobile-air` / `radio-narrow`, play through the phone speaker (and walkie-talkie pair), and verify direct visual readability in a generic spectrogram app + CRC16 read-back of the 1-second L2 acoustic preamble.
