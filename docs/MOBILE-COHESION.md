# Mobile Cohesion — the new Studio vs. the Android surface

**Date:** 2026-12-09 · **Scope:** design audit + plan. No app behaviour was changed.
**Desktop target:** the reworked Two-View Studio (`studio/index.html`, HEAD `322a418`).
**Mobile target:** the phone-first pair `studio/live.html` + `studio/source.html` as they run in Chrome on the
Galaxy A16, plus `synth.html` and `consensus.html` when opened on the phone.
**Evidence:** 20 fresh captures at 412×915 / 915×412 / 768×1024 / 1440×900 in
[`review/shots/cohesion/`](../review/shots/cohesion/), the Dec-3 device shots in
[`review/shots/phone/`](../review/shots/phone/), and a static concept board
([`concept-board.png`](../review/shots/cohesion/concept-board.png)).

> **Assumption to confirm:** "mobile Android version" here means the browser surfaces on the A16
> (`localhost:4173/studio/…`), which is what the Dec-3 phone screenshots show. If you mean a native
> APK living outside this checkout, the identity/chrome recommendations still hold but the IA section
> should be re-aimed — say the word and I'll redo that part.

> **Priority revision — 2026-12-09.** The phone's MVP is now the **two-mode spectrogram**: one clean
> field with a linear mic clock and a video-as-audio demo clock, plus a note on frame-sync reception.
> That spec is [`MOBILE-SPECTROGRAM.md`](MOBILE-SPECTROGRAM.md) and it comes before the DAW-cohesion
> phases below. Read this document as the **identity + chrome backlog** that the MVP must not violate,
> not as the first thing to build.

---

## 1. Verdict in one paragraph

The rework did not break mobile so much as **define a new visual language that mobile has not adopted**.
The Studio is now a dense, obsidian DAW: 46 px chrome, 13 px base type, 8–10.5 px mono labels, colour-coded
lanes, a 216 px 3D rack, and a mouse-scale control grid. The Android pair is still a sparse, single-purpose
instrument: system fonts, 15 px body, 52 px buttons, three controls on screen. They are recognisably
cousins, not siblings. The fix is **not** to shrink the DAW onto a phone. It is to keep one
identity (tokens, type, chrome, colour roles) and give the phone a different **posture** — one stage,
one thumb row, one sheet — then let the two share every component that isn't the canvas.

---

## 2. What the audit actually measured

All captures at CSS viewport 412×915 (A16 is ~411×891 CSS px at DPR 2.625; 412×915 is close enough for
layout truth). "Small targets" = visible interactive elements under 40 px in either axis.

| Surface | Page overflow | Header overflow | Small targets | Smallest text | Result |
|---|---|---|---|---|---|
| `studio/` | none — but **clipped** (`body` overflow hidden) | **536 px in 412** | 88 | 8 px | Desktop shrunk; right side unreachable |
| `studio/live.html` | none | none | 2 | 9.5 px | Clean, but empty-state CTA is broken |
| `studio/source.html` | none | none | 1 | 9.5 px | Same broken CTA |
| `studio/synth.html` | **499 px wide** (87 px scroll) | none | 32 | 8 px | Header collides; rack labels collide |
| `studio/consensus.html` | none | none (wraps to 96 px) | 20 | 9.5 px | Genuinely mobile-first; works |

### 2.1 The Studio on a phone is a clipped desktop

The phone gets the desktop composition with two cosmetic breakpoints
([`studio.css:1563`](../studio/studio.css#L1563)–[`:1571`](../studio/studio.css#L1571)): the 214 px source
browser is hidden and lane headers shrink from 158 px to 118 px. Nothing else changes. The app grid is still
`46px / 1fr / 216px` ([`studio.css:132`](../studio/studio.css#L132)), so the 4-Osc rack keeps a fixed 216 px
and the arrangement is squeezed into whatever is left.

What that produces at 412 px:

- The top bar is **124 px wider than the screen**. Play/stop survive at x 291–355, but *autostretch* is
  clipped at 391–419, *speed* starts at 428, *settings* at 435, *agent* at 459, and the sidebar toggle at
  520 — all offscreen, with no horizontal scroll to reach them. The **Export** button ends at 427, clipped
  by 15 px.
- Master bench, album titles, and the spec dock truncate to "Master Ben…", "12 slots…", "512×12 · 16–16…".
  Colour and hierarchy survive; the words do not.
- The rack switches to 2×2 ([`suite-shell.css:342`](../studio/suite-shell.css#L342)), so each card is ~189 px
  wide and the three rotaries + labels overlap ("WT POS / LEVEL / PHASE" collide).
- In landscape the header overflows by 17 px and the rack eats 216 of 412 px, leaving ~150 px for the bench.

![Studio at 412×915 — clipped chrome, truncated lane headers, 2×2 rack](../review/shots/cohesion/studio-a16.png)
![Studio landscape at 915×412 — header collision, bench crushed](../review/shots/cohesion/studio-a16-land.png)

### 2.2 The part that already works on the phone

Do not throw these away:

- **Optical Bench.** `Tab` / the expand button gives a full-viewport 370×730 canvas with the tool rail,
  1:1 reset, cavity rails, grid, and the cursor/selection footer
  ([`studio-bench-a16.png`](../review/shots/cohesion/studio-bench-a16.png)). This is the strongest phone
  screen the new GUI already has.
- **Export drawer.** At 412 it becomes a 360×869 slide-over with the cover, L2 badge, profile pills,
  pre-flight and the four export buttons stacked sanely
  ([`studio-export-a16.png`](../review/shots/cohesion/studio-export-a16.png)). Nearly shippable as-is.
- **`live.html` / `source.html` gestures.** Tap to freeze/resume, drag to pan, pinch/wheel to zoom, `⋯`
  settings sheet — the right interaction grammar for a one-stage instrument.
- **`consensus.html`.** Its own `@media (max-width:680px)` block
  ([`consensus.html:258`](../studio/consensus.html#L258)) is the only page that re-composes instead of
  shrinking. It is the proof that this codebase can do mobile-first when asked.
- **`suite-nav.js`.** The 720 px collapse to a surface menu already works
  ([`suite-shell.css:317`](../studio/suite-shell.css#L317)); the Studio and Synth both benefit.

### 2.3 Two real bugs, not just taste

1. **The primary empty-state button is stretched vertically.** In `live.html` and `source.html`, `.btn`
   carries `flex:1` for the bottom row ([`live.html:73`](../studio/live.html#L73),
   [`source.html:48`](../studio/source.html#L48)), but the same class is used inside `#empty`, a *column*
   flex container ([`live.html:61`](../studio/live.html#L61), [`source.html:38`](../studio/source.html#L38)).
   Result: "Start microphone" / "Choose an image" render as a ~630 px-tall green column on every viewport,
   not a button. This is why the empty phone screen looks like a broken spectrogram.
2. **`synth.html` scrolls sideways at 412.** The page's minimum width is 499 px because the top bar and
   sub-bar don't wrap ([`synth.html:33`](../studio/synth.html#L33), [`:81`](../studio/synth.html#L81));
   the 900 px media query only hides the timecode
   ([`synth.html:184`](../studio/synth.html#L184)).

![live.html empty state — the CTA is a 630 px column](../review/shots/cohesion/live-a16.png)
![synth.html at 412 — 87 px of sideways scroll, colliding header pills, overlapping rack labels](../review/shots/cohesion/synth-a16.png)

---

## 3. Where the design language split

`suite-shell.css` is the intended source of truth, but three surfaces privately redefine it. There are now
**three greens, three body colours, three muted greys and two type systems** in a five-surface suite.

| Token / trait | Canonical (`suite-shell`) | `live` / `source` | `consensus` | `synth` |
|---|---|---|---|---|
| accent green | `#34de86` | **`#39ff9e`** | **`#38d47a`** | `#34de86` |
| text | `#dce6f2` | `#e6edf6` | `#e8f1f6` | `#dce6f2` |
| muted | `#8495aa` | `#7d8b9c` | `#8ea3b3` | `#8495aa` |
| bg | `#05080d` | `#05070a` | `#05080d` | `#05080d` |
| mono | JetBrains Mono | **system mono** | JetBrains Mono | JetBrains Mono |
| body font / size | Plus Jakarta 13 px | **system-ui 15 px** | Plus Jakarta | Plus Jakarta 13 px |
| radii | 6 / 9 / 12 | 12 | mixed | 7 |
| header | 46 px, brand + triad + surfaces + timecode + transport + actions | 53 px wordmark + surface pill + status | 96 px wrapped | 46 px brand + transport + capture |
| primary action | **Export** | **Mic** | **Play wave** | **Capture WAV** |

Sources: [`suite-shell.css:7`](../studio/suite-shell.css#L7)–[`:68`](../studio/suite-shell.css#L68),
[`live.html:11`](../studio/live.html#L11), [`source.html:11`](../studio/source.html#L11),
[`consensus.html:14`](../studio/consensus.html#L14).

Two consequences worth naming:

- **The phone pages don't even load the fonts.** `index.html`, `synth.html` and `consensus.html` link Google
  Fonts ([`index.html:10`](../studio/index.html#L10)); `live.html` and `source.html` do not, so they fall back
  to system UI *even though* they import `suite-shell.css`. The typography gap is structural, not a rendering
  accident.
- **The phone pages look like a different product** at a glance: brighter neon green, larger system type,
  rounded 12 px controls, uppercase wordmark instead of the AllWave wave-mark. That is the single biggest
  "is this the same app?" tell.

---

## 4. The structural mismatch (why shrinking can't work)

The new Studio is organised as an **engineer's bench**: everything visible at once, mouse-precise, dense.
The phone is a **field recorder**: one thing visible, thumb-first, glanceable. The desktop IA assumes
simultaneity; the phone can only offer sequence. Concretely:

| Desktop assumption | Phone reality |
|---|---|
| 10 top-bar actions always visible | 412 px fits ~4; the rest are offscreen today |
| 214 px source browser + 158 px lane headers + 108 px meters | 412 − 158 − 108 leaves 146 px of signal |
| 216 px rack permanently docked | 216 of 915 is 24% of the screen, and 52% in landscape |
| 4 oscillator cards side by side | 4 cards at ~90 px wide are unreadable; the current 2×2 is ~189 px and still collides |
| hover, wheel, right-click, `Tab`, `Ctrl+Shift+A` | touch, long-press, swipe, sheet |
| 8–10.5 px labels | below the readable floor at arm's length |

So the plan below keeps **identity** identical and changes **composition per device**. That is the only
version of "cohesion" that doesn't make both worse.

---

## 5. Cohesion model — three layers

| Layer | What must match | What may differ |
|---|---|---|
| **1 · Identity** | Tokens, type ramp, icon set, brand mark, motion, colour roles | nothing |
| **2 · Chrome grammar** | Header height/behaviour, bottom action bar, sheet anatomy, segmented pills, chips | orientation, number of visible actions |
| **3 · Instrument posture** | The verbs — load, sculpt, play, measure, export | which verbs are on screen, in what order |

If layers 1 and 2 are shared, the phone can have a completely different layout and still feel like AllWave.
Today layers 1 and 2 are the ones drifting.

---

## 6. Proposed phone information architecture

Four spaces, one of which is a sheet at a time:

```text
NOW  (default)
├─ master bench, full-bleed, playhead, Hz/time rulers
├─ now-bar: 00:02.150 · BAR 05.2 · 24 cols/s
├─ clip strip: horizontal snap, 3 visible, current clip outlined violet
├─ tap stage → BENCH (full-screen optical bench, already works)
└─ dock:  Sources · ▶ · Rack · Export

SOURCES  (bottom sheet)
├─ Open Photo Album / Files
├─ Live Capture (webcam/screen)
├─ Frame Stacks / BitWave Hex
├─ Demo · Plasma Showreel
├─ Calibration · Tuning Fork
└─ Project assets (horizontal thumbs, reorder later)

LANES  (sheet, from the stage's mode pill)
└─ A / B / Z: mute · solo · Ø · cavity ±r · bits · κ · bus mode

RACK  (own space)
├─ OSC 1 | 2 | 3 | 4 segmented
├─ one large card (isometric canvas + ADSR)
└─ WT POS / LEVEL / PHASE as vertical faders + SYNC

EXPORT  (full-height sheet)
└─ cover + L2 badge → profile → pre-flight → WAV / MP3 CTA
```

Three navigation options, with trade-offs:

| Option | Shape | Pro | Con |
|---|---|---|---|
| **A · Stage + dock** *(recommended)* | stage + 4-slot bottom dock; header is brand + timecode + `⋯` | fewest chrome pixels; one primary action; keeps the bench as the hero | Rack/Export are one tap deeper than a tab bar |
| B · Four rooms | bottom tab bar: Now / Bench / Rack / Export | maximum discoverability | 4 destinations for a one-instrument app; each room feels thin |
| C · Bench-first | opens full-screen bench, floating transport pill | cinematic, great for mic/live | hides loading/arranging; worst for a first-time user |

Option **A** is the one that matches the existing mobile pair: `live.html` already has a three-button bottom
row and a `⋯` sheet. We would be extending its grammar, not inventing a new one.

![Concept board — Now / Sources / Rack / Export, using the new tokens](../review/shots/cohesion/concept-board.png)

*(Static concept only — [`review/mobile-concept.html`](../review/mobile-concept.html). It is not wired to the
app; it exists to make the composition argument concrete.)*

---

## 7. The design system, translated

### 7.1 Type

| Role | Desktop (keep) | Phone (new) |
|---|---|---|
| Body | Plus Jakarta 13 px / 1.4 | 14 px / 1.45 |
| Section label | JetBrains Mono 9–10 px, 0.14–0.16 em | 10 px, 0.14 em |
| Control label | 10.5 px mono | 12 px mono |
| Value / readout | 10.5–11 px mono, tabular | 13 px mono, tabular |
| Title | Space Grotesk 14–15 px | 15–16 px |
| Minimum | 8 px (don't take this to touch) | 11 px for mono labels, 12 px for anything tappable |

The rule: **density is allowed to drop on the phone; the type recipe is not allowed to change.**

### 7.2 Targets & spacing

- 44×44 px minimum on `(pointer: coarse)`; 48–52 px for the primary dock action.
- 4 / 8 / 12 / 16 / 24 spacing scale. Sheets use 16 px gutters, 12 px between rows.
- Radii: 6 (chips), 9 (buttons), 12 (cards), 18 (sheet top). No new values.
- Safe-area insets on every fixed edge. `index.html` currently lacks `viewport-fit=cover`
  ([`index.html:5`](../studio/index.html#L5)); live/source/synth already have it.
- One scroll axis per sheet. No nested scroll regions on a phone.

### 7.3 Colour roles (make the palette mean something)

| Accent | Means | Where |
|---|---|---|
| emerald `#34de86` | playback, Track A, "ready"/verified | transport, A lane, L2 badge |
| cyan `#42d4eb` | live input, I/Q, measurement | Mic, Live Capture, marquee readout |
| violet `#9d74f7` | source/album, frames | clip strip, Source rows |
| amber `#f5a623` | Track B, caution, frozen | B lane, frozen pill, codec warnings |
| rose `#f2647d` | Bus Z, cavity, error | Z lane, ±r rails, clipping |

The phone should use the **same five roles** — not a brighter green for "mobile".

### 7.4 Components to share (build once)

- `m-topbar` — 46 px, wave-mark + wordmark, timecode pill, `⋯`.
- `m-dock` — 60 px, 4 slots, 44 px primary, labels at 9 px.
- `m-sheet` — grab handle, title row, scroll body, sticky CTA.
- `m-row` — accent dot + title + mono sub + chevron (Sources, Lanes, Pre-flight).
- `m-seg` — segmented pills (Model/STFT/Flipbook, OSC 1–4, A/B/Z).
- `m-fader` — vertical track, 17 px knob, label + value; replaces rotaries on touch.
- `m-chip`, `m-meter`, `m-btn` (44 px), `m-empty` (title + one sentence + one CTA).

These belong in a new `studio/mobile-shell.css` (or an added section of `suite-shell.css`), **not** duplicated
inline in each page.

---

## 8. Desktop changes that make mobile cheaper

Small moves now that prevent rework later:

1. **Extract the chrome.** Brand, triad, surface menu, timecode, transport and overflow are copy-pasted in
   [index.html:18](../studio/index.html#L18), [synth.html:193](../studio/synth.html#L193),
   [live.html:107](../studio/live.html#L107) and [source.html:62](../studio/source.html#L62). A
   `suite-chrome.js` with slots (`header-left`, `header-center`, `header-right`) would let all five pages
   share one responsive header. The suite-nav module already proves the pattern.
2. **Split `studio.css`.** It is 1,571 lines mixing tokens, shell, lanes, rack, drawer and modals. A
   `studio-mobile.css` loaded after it (or a `@media (pointer:coarse)` block) is the low-risk path to a
   phone composition without touching desktop.
3. **Container queries for the rack.** The 4→2 column switch keys off the viewport
   ([`suite-shell.css:342`](../studio/suite-shell.css#L342)); on a phone the cards need to know *their*
   width, not the window's.
4. **Self-host the three families** (or adopt `font-display: swap` + a local fallback stack). The
   `fonts.googleapis.com` stylesheet is the only third-party boot request
   ([`docs/MOBILE-RECON.md`](MOBILE-RECON.md) §3.3-2), and two surfaces don't even load it.
5. **Give the Studio `viewport-fit=cover` and a `theme-color`** to match the other four pages.

---

## 9. Phased plan

Estimates assume one focused developer; each phase ends with a screenshot pass at 412/915/768/1440.

### P0 · Stop the bleeding (0.5–1 day)

> The **Demo slice** in [`MOBILE-SPECTROGRAM.md`](MOBILE-SPECTROGRAM.md) §6 lands first or alongside this
> phase; it is the product goal, and the items below are what stop the phone from looking broken while it
> ships.

- Fix the stretched empty-state CTA: `#empty .btn { flex: 0 0 auto; width: min(320px, 100%); }` in
  `live.html` / `source.html`.
- Stop the Studio top bar clipping: at ≤720 hide Agent, Settings, Sidebar and speed into the `⋯` sheet;
  keep brand + timecode + play + overflow. As an immediate guard, `overflow-x:auto` on `.top` (and
  `scrollbar-width:none`) so nothing is permanently unreachable.
- Fix `synth.html` at 412: allow the top bar to wrap or hide the status block; hide the sub-bar's lower-
  priority groups; fix the 4-Osc label overlap at 2-up.
- Unify tokens: delete the private `:root` blocks in `live.html` / `source.html`; remap `consensus.html`'s
  green/text/muted to the suite values (or add aliases so nothing renders differently).
- Load the fonts on live/source (or self-host for all).

**Acceptance:** no page-level horizontal scroll at 412; primary CTA ≥44 px; "Start microphone" is a button.

### P1 · One chrome (1–2 days)

- Add `mobile-shell.css` with `m-topbar` / `m-dock` / `m-sheet` / `m-row` / `m-seg` / `m-fader`.
- Migrate live/source/synth to the shared top bar and bottom action bar; keep their behaviour.
- Move settings and spec controls into the shared sheet anatomy (grab handle, title, sticky footer).
- Header geometry: 46 px everywhere; `⋯` as the single overflow affordance.

**Acceptance:** five surfaces, same header height, same brand mark, same type; side-by-side screenshots read
as one product.

### P2 · Studio "Now" (2–3 days)

- New phone composition: `.app` rows `46px / minmax(0,1fr) / 60px`; hide the rack dock and source browser on
  phones; stage full-bleed; clip strip as a horizontal snap rail; lane rows collapse to a **Lanes** sheet.
- Bottom dock: Sources · Play · Rack · Export; tap the stage → Bench.
- Move speed, agent, spec settings and the track toggles into the `⋯` sheet / Lanes sheet.
- Cap canvas DPR at 2 on coarse pointers; keep one visible canvas at a time on Now.

**Acceptance:** first-run path ≤3 taps (open → demo → play); no clipped controls; 44 px targets; landscape
keeps play + stage visible.

### P3 · Rack and Export as phone spaces (2 days)

- Rack: one card at a time, OSC 1–4 segmented, swipe between voices, WT POS / LEVEL / PHASE as faders with
  large drag zones, SYNC toggle. Keep the isometric canvas; drop the three rotaries on touch.
- Export: full-height sheet, cover above the fold, profiles 2×2, pre-flight as accordions, sticky
  WAV / MP3 CTA. Reuse the existing drawer markup and IDs so the audio path is unchanged.

**Acceptance:** all four voices reachable with one thumb; WAV export works on the A16; no control below 44 px.

### P4 · Bench gestures (1–2 days)

- Add two-pointer pinch zoom and two-finger pan to the bench/hero canvases (wheel exists today).
- Long-press to arm the marquee; double-tap to reset; keep the cursor/selection footer as a bottom pill.
- Verify `touch-action:none` and pointer-capture behaviour at DPR 2.625.

**Acceptance:** pinch 1–30 s; marquee reports `f0–f1 Hz · Δ ms · peak dBFS`; no page scroll while dragging.

### P5 · Guardrails (0.5 day)

- Promote [`review/mobile_audit.mjs`](../review/mobile_audit.mjs) to `npm run audit:mobile`, with budgets:
  - `document.scrollWidth ≤ innerWidth + 1`
  - `header.scrollWidth ≤ header.clientWidth + 1`
  - every primary control fully inside the viewport
  - interactive targets ≥44 px under `(pointer:coarse)`
  - body text ≥12 px; mono labels ≥10 px
  - zero runtime exceptions
- Keep the 20-shot matrix plus the concept board as the visual baseline.
- Update `docs/MOBILE-RECON.md` (its §3.3 gap list is now partly stale) and `studio/README.md`.

**Acceptance:** `npm run audit:mobile` green at 412, 915, 768, 1440; A16 device pass with `npm run phone`.

---

## 10. Quick wins (do these before the plan, if you only have an hour)

1. `#empty .btn { flex: 0 0 auto; }` — kills the 630 px green column.
2. `@media (max-width:720px){ #btn-agent, #btn-spec-settings, #btn-toggle-sidebar { display:none } }` plus an
   `⋯` entry point — recovers ~100 px of top bar and stops the clipped-Export look.
3. `synth.html` header: `flex-wrap:wrap` and hide the status block under 640 — removes the 87 px scroll.
4. Delete the private `:root` blocks in live/source — one-line-per-token change, immediate family resemblance.
5. Add `viewport-fit=cover` + `theme-color` to `index.html`.

---

## 11. Risks and decisions I'd want your call on

1. **Scope of "mobile Android."** Browser surfaces on the A16 (assumed here) vs. a native build.
2. **Phone default on open.** Last project (continuity) vs. a clean `Now` stage with the demo one tap away.
   I'd default to the last project, with a "Start here" card on first run.
3. **Rack on touch: faders or rotaries?** I recommend faders — bigger hit area, no hidden gesture, easier to
   read at a glance. The 3D isomerism is carried by the canvas, not the knob.
4. **Is Export a phone job?** WAV/MP3 + share sheet, or "send to desktop"? I'd ship WAV/MP3 and a copyable
   deep link, and leave the cover stress-check desktop-only.
5. **Offline install.** If the phone is a field tool, self-host fonts and add a minimal service worker/PWA
   manifest so a cold start doesn't wait on Google. This is a dependency decision, not a visual one.

---

## 12. What I changed in the repo

Additive only — no app behaviour, markup or styles were modified:

| Path | What |
|---|---|
| [`docs/MOBILE-COHESION.md`](MOBILE-COHESION.md) | this document |
| [`review/mobile_audit.mjs`](../review/mobile_audit.mjs) | 5 surfaces × 4 viewports, overflow/tap/font metrics + screenshots |
| [`review/mobile_probe.mjs`](../review/mobile_probe.mjs) | focused 412 px probe of the Studio top bar, Bench and Export drawer |
| [`review/mobile-concept.html`](../review/mobile-concept.html) | static concept board (not wired) |
| [`review/concept/`](../review/concept/) | the three crops the concept board embeds (tracked) |
| [`review/shot_concept.mjs`](../review/shot_concept.mjs) | renders the board |
| [`review/shots/cohesion/`](../review/shots/cohesion/) | 20 audit captures, `metrics.json`, `concept-board.png` |

`review/shots/` is gitignored by design, so the captures stay local — rerun the scripts to regenerate them.

Reproduce:

```sh
node review/serve.mjs 4173
node review/mobile_audit.mjs http://127.0.0.1:4173
node review/mobile_probe.mjs http://127.0.0.1:4173
node review/shot_concept.mjs http://127.0.0.1:4173
```

---

## 13. Success test

A first-time user on the A16, with no instructions, can:

1. open the studio and see a spectrogram within one screen;
2. load the demo from **Sources** (≤2 taps);
3. press play and watch the playhead (1 tap);
4. open the **Bench** by tapping the stage and measure a peak (≤2 gestures);
5. reach **Rack** and change WT POS (≤2 taps);
6. export a WAV from **Export** (≤3 taps);

…without horizontal scrolling, without a control under 44 px, and without ever seeing a desktop label
truncated to three characters. That — not pixel parity — is what "cohesive" should mean here.
