# Acoustic Consensus — Category Waveshaping for Anonymous Polls & Trivia

**A Simple, Mobile-First Real-World Use Case for AllWave / BitWave (*The Infinite Compassion*)**
*Companion to [`docs/FOURIER-SPEC.md`](./FOURIER-SPEC.md), [`docs/SUITE-CAUSALITY.md`](./SUITE-CAUSALITY.md), and [`docs/AGENT-INTERFACE.md`](./AGENT-INTERFACE.md)*

---

## 1. Origin & Human Insight: Participation Without Spotlight

In classrooms, group chats, and team discussions, participating often carries social friction from both directions:

- **Holding back when you know the answer** so others get a chance to think or speak up.
- **Staying quiet when unsure** to avoid being visibly wrong or visibly slow.

Small, joyful primitives (like emoji reactions) often mature into everyday social tools because they are effortless. **Acoustic Consensus** turns deterministic sine-wave synthesis into a simple, expressive, anonymous way to vote or answer together—without hand-raising, buzzer anxiety, or exposing *who* answered *when*.

---

## 2. The Core Model: One Parent Sine Wave, Four Option Sine Waves

Simplicity and elegance come from design, not force. We do **not** need to synthesize English text inside a heavy spectrogram; a single **1D BitWave green line** carries the entire room's state cleanly and musically:

1. **The Category = One Parent Sine Wave**
   - Example survey: **"Favorite Snack"** — a gentle, neutral parent sine wave $w_{\text{parent}}(t)$ representing the empty category.
2. **Each Option = Its Own Sine Wave on a Labeled Region**
   - **Grapes · Cashews · Jelly Beans · Cookies** — each choice is its own pure sine wave $s_k(t)$ occupying a dedicated region along the category wave (tuned to clean Just-Intonation intervals: `1/1`, `5/4`, `3/2`, `2/1`).
3. **The Natural Waveshaping of the Category IS the Tally**
   - Voting simply adds your option's sine wave directly onto the category wave:
     $$S_{\text{room}}(t) \;=\; w_{\text{parent}}(t) \;+\; \sum_{i=1}^{N} s_{c_i}(t)$$
   - As responses arrive, each region swells organically in direct proportion to how many people chose it. One glance at the glowing green 1D line (or one tap of **Play**) reveals the group's entire distribution immediately—without revealing who voted or how long anyone took.
4. **Swapping a Vote = Shifting Amplitude to Another Region**
   - Changing your vote from **Cookies** to **Grapes** is pure linear subtraction + addition:
     $$S'_{\text{room}}(t) \;=\; S_{\text{room}}(t) - s_{\text{old}}(t) + s_{\text{new}}(t)$$
   - One unit of amplitude simply shifts from one region of the category wave to another.
5. **Room Capacity & Even-Participation Invariant ($A_{\max} = N_{\text{room}} \cdot a_{\text{choice}}$)**
   - Knowing only a single non-identifying integer—the number of polled users $N_{\text{room}}$—sets the exact amplitude ceiling of the category wave:
     $$A_{\max} \;=\; N_{\text{room}} \cdot a_{\text{choice}}, \qquad \sum_{k} A_k \;\le\; A_{\max}$$
   - Everything works itself out from that one conservation bound:
     - **Even participation without spotlight:** $\sum_k A_k < A_{\max}$ shows how much of the room is still deciding without ever naming *who*; $\sum_k A_k = A_{\max}$ confirms 100% participation.
     - **Honest visual & audio headroom:** Pinning the waveform's `±A_max` rails prevents misleading auto-zoom and guarantees zero clipping even on a unanimous vote.
     - **Overflow guard:** $\sum_k A_k > A_{\max}$ immediately flags extra amplitude entering the wave beyond the polled room size.

---

## 3. FM / AM Duality: Polling-Entity Provenance vs. Responder Anonymity

A clean modulation split separates **who created the question** from **what the room answered**, with zero interference between the two:

- **FM (Frequency Modulation) = Polling Entity & Permanent Starting Wave:**
  At question-creation time, the teacher, trivia host, or market creator (e.g. *Ms. Rivera · Room 204* or *Polymarket Q412*) stamps the **Parent Category Wave** with their own deterministic FM signature:
  $$w_{\text{parent}}(t) \;=\; A_{\text{parent}}\sin\!\Big(2\pi f_{\text{host}}\,t + \beta_{\text{host}}\sin(2\pi f_{\text{mod}}\,t + \phi_q)\Big)$$
  - Every question from that polling entity carries the same recognizable FM carrier/modulator ratio (`f_host`, `f_mod`, `β`), while the question-time phase `φ_q` stamps that specific question's **starting category wave**.
  - **Self-Generative Time-Continuity & Trust Vector:** Each new poll $k$ created at timestamp $t_k$ does not reset to phase `0`—its FM phase advances continuously from the previous poll ($\Phi_k = (\Phi_{k-1} + 2\pi f_{\text{mod}}\Delta t + \delta_{k-1}) \bmod 2\pi$), and summing the entity's starting waves over time ($\sum_{k=1}^{M} w_k$) grows their cumulative **Trust Vector**. Like RX11's sample-rate / Chime time-zoom lens, zoomed in you see one question at moment $t_k$, while zoomed out each created poll is one continuous sample along the entity's identity timeline—making impersonation immediately break phase-continuity even if someone copies the entity's name.
  - Saving or publishing that starting category wave (`.wav` + 1D BitWave vector) gives responders a **record of permanence** outside the live poll—and stripping the tallied option waves from the final room mix (`S_room − Σ n_k s_k`) recovers the exact starting wave, null-verifying (`Ø = 0`) that the poll truly originated from that polling entity and was never swapped or spoofed.
- **AM (Amplitude Waveshaping) = Anonymous Responders:**
  Students and voters stay completely unmodulated and anonymous—simply adding equal units of amplitude onto their chosen option region. Subtracting the host's FM parent wave during tallying cancels it bit-for-bit (`0` cross-talk).

---

## 4. Preference Polls vs. Trivia / Boolean Questions (`Ø` Null Independence)

In a preference poll (*Favorite Snack*), the tallest region on the shaped category wave is the winner.

In a **trivia or boolean question** (where a right/wrong answer exists), the **correct answer** is an independent reference sine wave $s_{\text{ans}}(t)$—completely independent of how popular the crowd makes any other region:

- **Personal check (`s_mine − s_ans`):** Summing your recorded response with the inverted answer wave (`Ø`) produces an **exact flat zero line and silence** if and only if you got it right.
- **Room diagnostic (`S_room − n_correct · s_ans`):** Flattens only the correct region back to the parent wave, leaving the remaining regions waving—showing a teacher or host *what* the room missed without ever revealing *who* got it wrong.

---

## 5. Personal Validation Without Breaking Group Anonymity

Your **pre-submission audio render** (your recorded option sine wave, exportable as a `.wav` clip) and **live playback against the room wave** are your validation artifacts:

- **Private check (`Room − Mine`):** Play or view your archived wave subtracted from the public room wave locally on your device—watching and hearing your exact unit of amplitude lift cleanly out of its region without telling anyone what you picked.
- **Fix or dispute cleanly:** If something looks off in the room's tally, either **shift/re-submit** your synthesized wave or voluntarily share your archived personal `.wav` clip alongside the room's `.wav` render as simple, self-evident social proof.

---

## 6. Live Prototype & Verification

| File | Role |
|---|---|
| [`src/engine/consensus.js`](../src/engine/consensus.js) | Pure 1D category waveshaping, Host FM provenance & origin check, room capacity ceiling, amplitude-shift vote swap, `Ø` trivia nulling, BitWave hex projection, and 16-bit WAV export |
| [`test_consensus.mjs`](../test_consensus.mjs) | 8 deterministic checks (region orthogonality, natural tally, amplitude shift, personal subtraction, trivia `Ø` independence, room capacity invariant, WAV export, Host FM provenance) |
| [`studio/consensus.html`](../studio/consensus.html) & [`studio/consensus.js`](../studio/consensus.js) | Clean, mobile-ready **Favorite Snack / Trivia** Category Wave demo |

Run `node review/serve.mjs 4173` and open `http://127.0.0.1:4173/studio/consensus.html` (or refresh your open tab).
