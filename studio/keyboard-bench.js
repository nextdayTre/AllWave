// AllWave Tactile Keyboard, Live Scrolling Waterfall & Text-Card Generator.
//
// Gives non-musicians and sound designers immediate, lifelike visual-to-audio feedback:
//   • Click, drag-glissando, touch, QWERTY, or WebMIDI keys to play any image/screenshot live
//   • Real-time portamento pitch glide + Hold/Latch + Octave shift
//   • Split Live Stage: Source Image with sweeping scanline (left) + crisp scrolling STFT waterfall (right)
//   • Built-in crisp Text-Card renderer + Ctrl+V clipboard screenshot paste

import { getLut } from "../src/engine/colormaps.js";
import { dbToNorm } from "../src/engine/stft.js";

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const IS_BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];

// Two-row chromatic QWERTY layout mapped relative to keyboard base octave (starting at C)
const QWERTY_MAP = {
  KeyA: 0,  KeyW: 1,  KeyS: 2,  KeyE: 3,  KeyD: 4,
  KeyF: 5,  KeyT: 6,  KeyG: 7,  KeyY: 8,  KeyH: 9,
  KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14,
  KeyP: 15, Semicolon: 16, Quote: 17,
};
const QWERTY_LABELS = [
  "A", "W", "S", "E", "D", "F", "T", "G", "Y", "H", "U", "J",
  "K", "O", "L", "P", ";", "'",
];

export function midiToName(midi) {
  const m = Math.round(midi);
  const oct = Math.floor(m / 12) - 1;
  return `${NOTE_NAMES[((m % 12) + 12) % 12]}${oct}`;
}

/**
 * Render crisp, high-contrast typography on pure black (#000000) into RGBA bytes,
 * tuned for maximum spectrogram legibility in linear-Hz playback.
 */
export function renderTextCardRGBA(title, body = "", { w = 720, h = 360 } = {}) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);

  const padX = Math.round(w * 0.05);
  const maxW = w - padX * 2;
  const cleanTitle = String(title || "AllWave: Sound Was Here First").trim();
  const cleanBody = String(body || "").trim();

  ctx.textBaseline = "top";
  ctx.textAlign = "left";

  if (!cleanBody) {
    // Bold single-headline card fills vertical band generously for ultra-crisp spectrogram text
    let size = Math.round(h * 0.24);
    ctx.font = `700 ${size}px "Space Grotesk", "Plus Jakarta Sans", system-ui, sans-serif`;
    const words = cleanTitle.split(/\s+/);
    const lines = [];
    let cur = "";
    for (const word of words) {
      const next = cur ? `${cur} ${word}` : word;
      if (ctx.measureText(next).width > maxW && cur) {
        lines.push(cur);
        cur = word;
      } else {
        cur = next;
      }
    }
    if (cur) lines.push(cur);
    while (lines.length * size * 1.24 > h * 0.78 && size > 20) {
      size -= 4;
      ctx.font = `700 ${size}px "Space Grotesk", "Plus Jakarta Sans", system-ui, sans-serif`;
    }
    const lineH = size * 1.22;
    let y = Math.round((h - lines.length * lineH) * 0.5);
    ctx.fillStyle = "#ffffff";
    for (const line of lines) {
      ctx.fillText(line, padX, y);
      y += lineH;
    }
  } else {
    // Title + wrapped body card (Harmor-style readable paragraph)
    const titleSize = Math.round(h * 0.135);
    ctx.font = `700 ${titleSize}px "Space Grotesk", "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.fillStyle = "#e6fff3";
    ctx.fillText(cleanTitle, padX, Math.round(h * 0.07), maxW);

    const bodySize = Math.round(h * 0.074);
    ctx.font = `600 ${bodySize}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.fillStyle = "#d4f7ff";
    const lineH = Math.round(bodySize * 1.38);
    const words = cleanBody.split(/\s+/);
    let cur = "";
    let y = Math.round(h * 0.28);
    const maxY = h - Math.round(h * 0.08);
    for (const word of words) {
      const next = cur ? `${cur} ${word}` : word;
      if (ctx.measureText(next).width > maxW && cur) {
        if (y + lineH > maxY) break;
        ctx.fillText(cur, padX, y);
        y += lineH;
        cur = word;
      } else {
        cur = next;
      }
    }
    if (cur && y + bodySize <= maxY) ctx.fillText(cur, padX, y);
  }

  const img = ctx.getImageData(0, 0, w, h);
  return { rgba: new Uint8ClampedArray(img.data), w, h };
}

/**
 * Create the docked Tactile Piano Keyboard + Live Scrolling STFT Waterfall controller.
 */
export function createKeyboardBench(hostEl, callbacks = {}) {
  const ROOT_MIDI = 60; // C4 = 1.00x pitch
  const NUM_OCTAVES = 3; // 37 keys (3 full octaves + top C)

  const kb = {
    baseOctave: 3,      // C3..C6 (C4 sits right in the middle)
    glideMs: 75,
    hold: false,
    slotLock: true,     // true = loop selected image/slot; false = full timeline
    qwertyOn: true,
    activeMidi: null,
    heldPointerMidi: null,
    heldKeys: new Map(), // code -> midi
    midiInputs: 0,
    pitchRatio: 1,
    wfMaxHz: 12000,
    collapsed: false,
    textBarOpen: false,
    sourceMode: "spec", // "spec" (Image/Timeline Spectrogram) | "wt" (4-Osc Wavetable Bank)
  };

  // Dedicated offscreen scrolling STFT waterfall (right -> left so text reads forward!)
  const wfCanvas = document.createElement("canvas");
  wfCanvas.width = 680;
  wfCanvas.height = 360;
  const wfCtx = wfCanvas.getContext("2d", { willReadFrequently: false });
  wfCtx.fillStyle = "#05070a";
  wfCtx.fillRect(0, 0, wfCanvas.width, wfCanvas.height);

  // Reusable 1-pixel vertical column ImageData & FFT buffer
  let colImg = wfCtx.createImageData(1, wfCanvas.height);
  let fftBuf = null;
  let lastWfTs = 0;

  // Source image preview cache so we don't allocate a canvas every animation frame
  const srcCache = { slotRef: null, canvas: document.createElement("canvas") };

  function clearWaterfall() {
    wfCtx.fillStyle = "#05070a";
    wfCtx.fillRect(0, 0, wfCanvas.width, wfCanvas.height);
  }

  function ensureWaterfallSize(w, h) {
    const tw = Math.max(240, Math.min(1100, Math.round(w)));
    const th = Math.max(140, Math.min(540, Math.round(h)));
    if (Math.abs(wfCanvas.width - tw) < 8 && Math.abs(wfCanvas.height - th) < 8) return;
    const prev = document.createElement("canvas");
    prev.width = wfCanvas.width;
    prev.height = wfCanvas.height;
    prev.getContext("2d").drawImage(wfCanvas, 0, 0);
    wfCanvas.width = tw;
    wfCanvas.height = th;
    wfCtx.fillStyle = "#05070a";
    wfCtx.fillRect(0, 0, tw, th);
    wfCtx.drawImage(prev, 0, 0, prev.width, prev.height, tw - prev.width, 0, prev.width, th);
    colImg = wfCtx.createImageData(1, th);
  }

  /**
   * Push one fresh zero-smoothing STFT column onto the right edge of the waterfall
   * and shift existing columns left by `pxStep` pixels.
   */
  function stepWaterfall(analyser, sr, {
    colormap = "allwave_emerald",
    gamma = 1.0,
    lowDb = -82,
    highDb = -4,
    gateDb = -120,
    freqScale = "linear",
    fMinHz = 60,
    fMaxHz = 12000,
    pxStep = 2,
  } = {}) {
    if (!analyser) return;
    const bins = analyser.frequencyBinCount;
    if (!fftBuf || fftBuf.length !== bins) fftBuf = new Float32Array(bins);
    analyser.getFloatFrequencyData(fftBuf);

    const W = wfCanvas.width;
    const H = wfCanvas.height;
    const step = Math.max(1, Math.min(4, pxStep | 0));

    // Shift left by `step` pixels (newest audio enters on the right -> text reads left-to-right!)
    wfCtx.globalCompositeOperation = "copy";
    wfCtx.drawImage(wfCanvas, step, 0, W - step, H, 0, 0, W - step, H);
    wfCtx.globalCompositeOperation = "source-over";

    const lut = getLut(colormap);
    const useGamma = gamma > 0 && gamma !== 1;
    const nyq = sr * 0.5;
    const fLo = Math.max(20, fMinHz);
    const fHi = Math.min(nyq, Math.max(fLo + 200, fMaxHz));
    const isLog = freqScale === "log";
    const data = colImg.data;

    for (let y = 0; y < H; y++) {
      const u = 1 - y / Math.max(1, H - 1);
      const f = isLog ? (fLo * Math.pow(fHi / fLo, u)) : (fLo + u * (fHi - fLo));
      const binF = (f / nyq) * (bins - 1);
      const b0 = Math.max(0, Math.min(bins - 1, binF | 0));
      const b1 = Math.min(bins - 1, b0 + 1);
      const frac = binF - b0;
      const dbVal = fftBuf[b0] * (1 - frac) + fftBuf[b1] * frac;

      let v = dbToNorm(dbVal, lowDb, highDb);
      if (gateDb > lowDb && dbVal < gateDb) v = 0;
      if (useGamma && v > 0) v = Math.pow(v, gamma);
      const idx = Math.max(0, Math.min(255, Math.round(v * 255))) * 3;
      const o = y * 4;
      data[o] = lut[idx];
      data[o + 1] = lut[idx + 1];
      data[o + 2] = lut[idx + 2];
      data[o + 3] = 255;
    }

    for (let dx = 0; dx < step; dx++) {
      wfCtx.putImageData(colImg, W - step + dx, 0);
    }
  }

  /**
   * Draw the Harmor-inspired split Live Performance Stage directly on the studio hero canvas:
   *   Left (~38%): Active source image / pasted screenshot + live vertical scanline
   *   Right (~62%): Live scrolling STFT waterfall + Hz scale + live pitch badge
   */
  function drawLiveStage(ctx, W, H, dpr, {
    slot,
    slotFrac = 0,
    playing = false,
    analyser = null,
    sr = 48000,
    colormap = "allwave_emerald",
    gamma = 1.0,
    lowDb = -82,
    highDb = -4,
    gateDb = -120,
    freqAxis = "linear",
    fMinHz = 120,
    fMaxHz = 8000,
    pitchRatio = 1,
    nowTs = 0,
  }) {
    ctx.fillStyle = "#05070a";
    ctx.fillRect(0, 0, W, H);

    const pad = Math.round(8 * dpr);
    const gap = Math.round(8 * dpr);
    const leftW = Math.max(Math.round(180 * dpr), Math.round((W - pad * 2 - gap) * 0.37));
    const rightX = pad + leftW + gap;
    const rightW = Math.max(Math.round(200 * dpr), W - rightX - pad);
    const boxH = Math.max(60, H - pad * 2);

    // 1. LEFT PANEL — Source image + crisp vertical playhead scanline
    ctx.save();
    ctx.fillStyle = "#070b10";
    ctx.strokeStyle = "rgba(148, 175, 206, 0.22)";
    ctx.lineWidth = Math.max(1, dpr);
    ctx.fillRect(pad, pad, leftW, boxH);
    ctx.strokeRect(pad + 0.5, pad + 0.5, leftW - 1, boxH - 1);

    let imgRect = { x: pad, y: pad, w: leftW, h: boxH };
    if (slot && slot.rgba && slot.w && slot.h) {
      if (srcCache.slotRef !== slot) {
        srcCache.slotRef = slot;
        srcCache.canvas.width = slot.w;
        srcCache.canvas.height = slot.h;
        srcCache.canvas.getContext("2d").putImageData(
          new ImageData(new Uint8ClampedArray(slot.rgba), slot.w, slot.h), 0, 0
        );
      }
      const inset = Math.round(6 * dpr);
      const availW = Math.max(10, leftW - inset * 2);
      const availH = Math.max(10, boxH - inset * 2);
      const scale = Math.min(availW / slot.w, availH / slot.h);
      const dw = Math.round(slot.w * scale);
      const dh = Math.round(slot.h * scale);
      const dx = pad + Math.round((leftW - dw) * 0.5);
      const dy = pad + Math.round((boxH - dh) * 0.5);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(srcCache.canvas, dx, dy, dw, dh);
      imgRect = { x: dx, y: dy, w: dw, h: dh };

      // Live vertical scanline sweeping across the screenshot
      const scanX = imgRect.x + Math.max(0, Math.min(1, slotFrac)) * imgRect.w;
      ctx.strokeStyle = playing ? "rgba(255, 255, 255, 0.94)" : "rgba(52, 222, 134, 0.48)";
      ctx.lineWidth = Math.max(1.5, 1.8 * dpr);
      ctx.beginPath();
      ctx.moveTo(scanX, imgRect.y);
      ctx.lineTo(scanX, imgRect.y + imgRect.h);
      ctx.stroke();

      if (playing) {
        const glow = ctx.createLinearGradient(scanX - 14 * dpr, 0, scanX + 4 * dpr, 0);
        glow.addColorStop(0, "rgba(52, 222, 134, 0)");
        glow.addColorStop(1, "rgba(52, 222, 134, 0.24)");
        ctx.fillStyle = glow;
        ctx.fillRect(Math.max(imgRect.x, scanX - 14 * dpr), imgRect.y, Math.min(14 * dpr, scanX - imgRect.x), imgRect.h);
      }
    } else {
      ctx.fillStyle = "rgba(180, 200, 224, 0.55)";
      ctx.font = `${Math.round(11 * dpr)}px "JetBrains Mono", monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Ctrl+V a screenshot or click Text Card", pad + leftW * 0.5, pad + boxH * 0.5);
    }

    // Left HUD label
    drawMiniPill(
      ctx,
      slot ? `IMG · ${slot.name.slice(0, 22)}` : "IMG · Ctrl+V paste",
      pad + 6 * dpr,
      pad + 6 * dpr,
      dpr,
      "#dce8f5"
    );
    ctx.restore();

    // 2. RIGHT PANEL — Live Scrolling STFT Waterfall
    const wfTopHz = Math.min(sr * 0.48, Math.max(fMaxHz * 1.65, 12000));
    const wfMinHz = freqAxis === "log" ? Math.max(30, fMinHz * 0.5) : 40;
    kb.wfMaxHz = wfTopHz;

    ensureWaterfallSize(Math.round(rightW / dpr), Math.round(boxH / dpr));
    if (playing && analyser) {
      const dt = lastWfTs ? (nowTs - lastWfTs) : 16;
      if (dt >= 14) {
        lastWfTs = nowTs;
        const pxStep = Math.max(2, Math.min(4, Math.round(dt / 9)));
        stepWaterfall(analyser, sr, {
          colormap,
          gamma: Math.min(gamma, 0.78),
          lowDb: Math.max(lowDb, -76),
          highDb: Math.min(highDb, -14),
          gateDb,
          freqScale: freqAxis,
          fMinHz: wfMinHz,
          fMaxHz: wfTopHz,
          pxStep,
        });
      }
    } else {
      lastWfTs = nowTs;
    }

    ctx.save();
    ctx.fillStyle = "#05070a";
    ctx.fillRect(rightX, pad, rightW, boxH);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(wfCanvas, rightX, pad, rightW, boxH);
    ctx.strokeStyle = playing ? "rgba(52, 222, 134, 0.42)" : "rgba(148, 175, 206, 0.22)";
    ctx.lineWidth = Math.max(1, dpr);
    ctx.strokeRect(rightX + 0.5, pad + 0.5, rightW - 1, boxH - 1);

    // Subtle right-edge Hz axis ticks
    const ticks = freqAxis === "log"
      ? [100, 250, 500, 1000, 2000, 4000, 8000, 16000]
      : [1000, 2000, 4000, 6000, 8000, 10000, 12000, 16000];
    ctx.font = `${Math.round(9.5 * dpr)}px "JetBrains Mono", monospace`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const f of ticks) {
      if (f <= wfMinHz || f >= wfTopHz * 0.98) continue;
      const u = freqAxis === "log"
        ? Math.log(f / wfMinHz) / Math.log(wfTopHz / wfMinHz)
        : (f - wfMinHz) / (wfTopHz - wfMinHz);
      const y = pad + (1 - u) * boxH;
      ctx.strokeStyle = "rgba(180, 210, 240, 0.14)";
      ctx.beginPath();
      ctx.moveTo(rightX, y);
      ctx.lineTo(rightX + rightW, y);
      ctx.stroke();
      ctx.fillStyle = "rgba(210, 228, 246, 0.62)";
      ctx.fillText(f >= 1000 ? `${(f / 1000).toFixed(f % 1000 ? 1 : 0)}k` : `${f}`, rightX + rightW - 5 * dpr, y);
    }

    // Active transposed band bracket on right edge (shows exact current height of text in Hz!)
    const curLo = Math.max(wfMinHz, fMinHz * pitchRatio);
    const curHi = Math.min(wfTopHz, fMaxHz * pitchRatio);
    const mapY = (f) => {
      const u = freqAxis === "log"
        ? Math.log(Math.max(wfMinHz, f) / wfMinHz) / Math.log(wfTopHz / wfMinHz)
        : (f - wfMinHz) / (wfTopHz - wfMinHz);
      return pad + (1 - Math.max(0, Math.min(1, u))) * boxH;
    };
    const yHi = mapY(curHi);
    const yLo = mapY(curLo);
    ctx.fillStyle = playing ? "rgba(52, 222, 134, 0.85)" : "rgba(52, 222, 134, 0.35)";
    ctx.fillRect(rightX + rightW - 3 * dpr, yHi, 3 * dpr, Math.max(2 * dpr, yLo - yHi));

    // Right HUD pill
    const noteStr = kb.activeMidi != null ? midiToName(kb.activeMidi) : "C4";
    const st = kb.activeMidi != null ? kb.activeMidi - ROOT_MIDI : 0;
    const stStr = `${st >= 0 ? "+" : ""}${st}st`;
    drawMiniPill(
      ctx,
      playing
        ? `LIVE STFT · ${noteStr} (${stStr} · ${pitchRatio.toFixed(2)}×)`
        : "LIVE STFT · Play a key below (or press A–L)",
      rightX + 6 * dpr,
      pad + 6 * dpr,
      dpr,
      playing ? "#6ef2b0" : "#b8cbe0"
    );
    ctx.restore();
  }

  function drawMiniPill(ctx, text, x, y, dpr, color) {
    ctx.save();
    ctx.font = `500 ${Math.round(10 * dpr)}px "JetBrains Mono", monospace`;
    const tw = ctx.measureText(text).width;
    const px = 6 * dpr;
    const h = 18 * dpr;
    ctx.fillStyle = "rgba(5, 8, 12, 0.82)";
    ctx.strokeStyle = "rgba(148, 175, 206, 0.24)";
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    ctx.roundRect(x, y, tw + px * 2, h, 4 * dpr);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + px, y + h * 0.5);
    ctx.restore();
  }

  // ---------------------------------------------------------------- DOM build
  hostEl.innerHTML = `
    <div class="kb-bar">
      <div class="kb-bar-left">
        <span class="kb-title mono">KEYS</span>
        <div class="kb-src-seg" role="group" aria-label="Keyboard synth source">
          <button type="button" class="kb-src-btn on" data-kbsrc="spec" title="Play Image / Spectrogram Timeline live">Spec</button>
          <button type="button" class="kb-src-btn" data-kbsrc="wt" title="Play the 4-Oscillator Wavetable Frame Bank live">WT Bank</button>
        </div>
        <span class="kb-readout mono" id="kb-readout">C4 &middot; 0st &middot; 1.00&times;</span>
        <div class="kb-oct-grp" role="group" aria-label="Keyboard octave">
          <button type="button" class="kb-mini-btn" id="kb-oct-dn" title="Shift keyboard down 1 octave">Oct &minus;</button>
          <span class="kb-oct-lbl mono" id="kb-oct-lbl">C3–C6</span>
          <button type="button" class="kb-mini-btn" id="kb-oct-up" title="Shift keyboard up 1 octave">Oct +</button>
        </div>
        <label class="kb-ctl" title="Legato portamento glide time when sliding or switching keys">
          <span>Glide</span>
          <input id="kb-glide" type="range" min="0" max="300" step="5" value="75" aria-label="Portamento glide milliseconds">
          <b class="mono" id="kb-glide-val">75ms</b>
        </label>
        <button type="button" class="chip-toggle" id="kb-hold" aria-pressed="false" title="Hold / Latch: tap a key and let go to keep looping while gliding pitch">Hold</button>
        <button type="button" class="chip-toggle on" id="kb-slot-lock" aria-pressed="true" title="Loop only the selected image/clip when playing keys (off = sweep entire timeline)">Clip</button>
        <button type="button" class="chip-toggle on" id="kb-qwerty" aria-pressed="true" title="Play notes with computer keyboard keys A–L">QWERTY</button>
      </div>
      <div class="kb-bar-right">
        <button type="button" class="kb-action-btn" id="kb-paste-btn" title="Paste a screenshot from clipboard (Ctrl+V)">Paste Img</button>
        <button type="button" class="kb-action-btn" id="kb-text-btn" title="Type text to turn into a playable spectrogram card">Type Text</button>
        <button type="button" class="kb-mini-btn" id="kb-clear-wf" title="Clear the live scrolling waterfall">Clear</button>
        <span class="kb-midi-pill mono hidden" id="kb-midi-pill" title="WebMIDI controller connected">MIDI</span>
      </div>
    </div>
    <div class="kb-text-bar hidden" id="kb-text-bar">
      <input type="text" id="kb-text-title" class="kb-text-inp" placeholder="Headline (e.g. The Truth Hz: Sound Was Here First)" value="The Truth Hz: Sound Was Here First" aria-label="Text card headline">
      <input type="text" id="kb-text-body" class="kb-text-inp kb-text-body" placeholder="Optional paragraph text…" value="Cognition burns calories, depiction rides photons, and speech vibrates air. Hear your words directly in the frequency domain." aria-label="Text card body">
      <button type="button" class="primary kb-text-go" id="kb-text-go">Render Card</button>
      <button type="button" class="ghost kb-mini-btn" id="kb-text-cancel">&times;</button>
    </div>
    <div class="kb-keys-wrap" id="kb-keys-wrap" role="group" aria-label="Playable piano keyboard"></div>
  `;

  const elReadout = hostEl.querySelector("#kb-readout");
  const elOctLbl = hostEl.querySelector("#kb-oct-lbl");
  const elGlide = hostEl.querySelector("#kb-glide");
  const elGlideVal = hostEl.querySelector("#kb-glide-val");
  const elHold = hostEl.querySelector("#kb-hold");
  const elSlotLock = hostEl.querySelector("#kb-slot-lock");
  const elQwerty = hostEl.querySelector("#kb-qwerty");
  const elKeysWrap = hostEl.querySelector("#kb-keys-wrap");
  const elTextBar = hostEl.querySelector("#kb-text-bar");
  const elTextTitle = hostEl.querySelector("#kb-text-title");
  const elTextBody = hostEl.querySelector("#kb-text-body");
  const elMidiPill = hostEl.querySelector("#kb-midi-pill");

  const keyEls = new Map(); // midi -> HTMLElement

  function updateReadout(midi, ratio, sounding) {
    const m = midi != null ? midi : ROOT_MIDI;
    const r = Number.isFinite(ratio) ? ratio : Math.pow(2, (m - ROOT_MIDI) / 12);
    kb.pitchRatio = r;
    const st = m - ROOT_MIDI;
    elReadout.textContent = `${midiToName(m)} · ${st >= 0 ? "+" : ""}${st}st · ${r.toFixed(2)}×`;
    elReadout.classList.toggle("active", !!sounding);
  }

  function highlightActiveKey(midi) {
    for (const [m, el] of keyEls) {
      el.classList.toggle("active", m === midi);
    }
  }

  function triggerNote(midi, { legato = false } = {}) {
    const wasActive = kb.activeMidi !== null;
    kb.activeMidi = midi;
    highlightActiveKey(midi);
    const ratio = Math.pow(2, (midi - ROOT_MIDI) / 12);
    updateReadout(midi, ratio, true);
    if (callbacks.onNoteOn) {
      callbacks.onNoteOn({
        midi,
        rootMidi: ROOT_MIDI,
        pitchRatio: ratio,
        glideMs: kb.glideMs,
        legato: legato || (kb.hold && wasActive),
        slotLock: kb.slotLock,
        sourceMode: kb.sourceMode,
      });
    }
  }

  function releaseNote(midi) {
    if (kb.hold) return; // Hold/Latch keeps playing until toggled off or stopped
    if (kb.heldKeys.size > 0) {
      // Return to most recently held QWERTY key with smooth legato glide
      const last = Array.from(kb.heldKeys.values()).pop();
      triggerNote(last, { legato: true });
      return;
    }
    if (kb.heldPointerMidi !== null && kb.heldPointerMidi !== midi) {
      triggerNote(kb.heldPointerMidi, { legato: true });
      return;
    }
    kb.activeMidi = null;
    highlightActiveKey(null);
    updateReadout(midi, Math.pow(2, (midi - ROOT_MIDI) / 12), false);
    if (callbacks.onNoteOff) callbacks.onNoteOff({ midi });
  }

  function releaseAll() {
    kb.heldKeys.clear();
    kb.heldPointerMidi = null;
    kb.activeMidi = null;
    highlightActiveKey(null);
    updateReadout(ROOT_MIDI, 1, false);
    if (callbacks.onNoteOff) callbacks.onNoteOff({ all: true });
  }

  function buildKeys() {
    elKeysWrap.innerHTML = "";
    keyEls.clear();
    const startMidi = (kb.baseOctave + 1) * 12; // e.g. oct 3 -> C3 (48)
    const endMidi = startMidi + NUM_OCTAVES * 12; // inclusive top C -> 37 keys
    elOctLbl.textContent = `${midiToName(startMidi)}–${midiToName(endMidi)}`;

    const whites = [];
    for (let m = startMidi; m <= endMidi; m++) {
      if (!IS_BLACK[m % 12]) whites.push(m);
    }

    const whiteRow = document.createElement("div");
    whiteRow.className = "kb-whites";
    const blackLayer = document.createElement("div");
    blackLayer.className = "kb-blacks";

    const wCount = whites.length;
    whites.forEach((m, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kb-key kb-white" + (m === ROOT_MIDI ? " is-root" : "");
      btn.dataset.midi = String(m);
      btn.setAttribute("aria-label", midiToName(m));
      const rel = m - startMidi;
      const qLbl = kb.qwertyOn && rel >= 0 && rel < QWERTY_LABELS.length ? QWERTY_LABELS[rel] : "";
      const cLbl = m % 12 === 0 ? midiToName(m) : "";
      btn.innerHTML = `${qLbl ? `<span class="kb-q">${qLbl}</span>` : ""}${cLbl ? `<span class="kb-c">${cLbl}</span>` : ""}`;
      whiteRow.appendChild(btn);
      keyEls.set(m, btn);

      // Add sharp key positioned cleanly between white[idx] and white[idx+1]
      const sharp = m + 1;
      if (sharp <= endMidi && IS_BLACK[sharp % 12]) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "kb-key kb-black";
        b.dataset.midi = String(sharp);
        b.setAttribute("aria-label", midiToName(sharp));
        const leftPct = ((idx + 1) / wCount) * 100;
        b.style.left = `${leftPct}%`;
        b.style.width = `${(0.62 / wCount) * 100}%`;
        const bRel = sharp - startMidi;
        const bq = kb.qwertyOn && bRel >= 0 && bRel < QWERTY_LABELS.length ? QWERTY_LABELS[bRel] : "";
        if (bq) b.innerHTML = `<span class="kb-q">${bq}</span>`;
        blackLayer.appendChild(b);
        keyEls.set(sharp, b);
      }
    });

    elKeysWrap.appendChild(whiteRow);
    elKeysWrap.appendChild(blackLayer);
  }

  // Pointer click + smooth glissando drag across keys
  let activePointerId = null;
  function keyAtPoint(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    const key = el && el.closest ? el.closest(".kb-key") : null;
    if (!key || !elKeysWrap.contains(key)) return null;
    const m = parseInt(key.dataset.midi, 10);
    return Number.isFinite(m) ? m : null;
  }

  elKeysWrap.addEventListener("pointerdown", (e) => {
    const m = keyAtPoint(e.clientX, e.clientY);
    if (m == null) return;
    e.preventDefault();
    activePointerId = e.pointerId;
    try { elKeysWrap.setPointerCapture(e.pointerId); } catch (_) {}
    kb.heldPointerMidi = m;
    triggerNote(m, { legato: kb.hold && kb.activeMidi !== null });
  });

  elKeysWrap.addEventListener("pointermove", (e) => {
    if (activePointerId !== e.pointerId) return;
    const m = keyAtPoint(e.clientX, e.clientY);
    if (m != null && m !== kb.heldPointerMidi) {
      kb.heldPointerMidi = m;
      triggerNote(m, { legato: true });
    }
  });

  const endPointer = (e) => {
    if (activePointerId !== e.pointerId) return;
    const released = kb.heldPointerMidi;
    activePointerId = null;
    kb.heldPointerMidi = null;
    if (released != null) releaseNote(released);
  };
  elKeysWrap.addEventListener("pointerup", endPointer);
  elKeysWrap.addEventListener("pointercancel", endPointer);

  // QWERTY playable keyboard
  const isTextFocused = () => {
    const a = document.activeElement;
    if (!a) return false;
    const tag = a.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || a.isContentEditable;
  };

  window.addEventListener("keydown", (e) => {
    if (!kb.qwertyOn || kb.collapsed || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTextFocused()) return;
    const rel = QWERTY_MAP[e.code];
    if (rel === undefined) return;
    e.preventDefault();
    const midi = (kb.baseOctave + 1) * 12 + rel;
    const wasHeld = kb.heldKeys.size > 0 || kb.activeMidi !== null;
    kb.heldKeys.set(e.code, midi);
    triggerNote(midi, { legato: wasHeld });
  });

  window.addEventListener("keyup", (e) => {
    if (!kb.heldKeys.has(e.code)) return;
    const midi = kb.heldKeys.get(e.code);
    kb.heldKeys.delete(e.code);
    releaseNote(midi);
  });

  window.addEventListener("blur", () => {
    if (!kb.hold && (kb.heldKeys.size > 0 || kb.heldPointerMidi !== null)) {
      releaseAll();
    }
  });

  // Control wiring
  hostEl.querySelector("#kb-oct-dn").onclick = () => {
    kb.baseOctave = Math.max(1, kb.baseOctave - 1);
    buildKeys();
  };
  hostEl.querySelector("#kb-oct-up").onclick = () => {
    kb.baseOctave = Math.min(5, kb.baseOctave + 1);
    buildKeys();
  };
  elGlide.oninput = () => {
    kb.glideMs = parseInt(elGlide.value, 10) || 0;
    elGlideVal.textContent = `${kb.glideMs}ms`;
  };
  elHold.onclick = () => {
    kb.hold = !kb.hold;
    elHold.classList.toggle("on", kb.hold);
    elHold.setAttribute("aria-pressed", String(kb.hold));
    if (!kb.hold && kb.heldKeys.size === 0 && kb.heldPointerMidi === null && kb.activeMidi !== null) {
      releaseAll();
    }
  };
  elSlotLock.onclick = () => {
    kb.slotLock = !kb.slotLock;
    elSlotLock.classList.toggle("on", kb.slotLock);
    elSlotLock.setAttribute("aria-pressed", String(kb.slotLock));
    elSlotLock.textContent = kb.slotLock ? "Clip" : "All";
    if (callbacks.onSlotLockChange) callbacks.onSlotLockChange(kb.slotLock);
  };
  elQwerty.onclick = () => {
    kb.qwertyOn = !kb.qwertyOn;
    elQwerty.classList.toggle("on", kb.qwertyOn);
    elQwerty.setAttribute("aria-pressed", String(kb.qwertyOn));
    buildKeys();
  };
  hostEl.querySelector("#kb-clear-wf").onclick = clearWaterfall;

  function setSourceMode(mode) {
    const m = mode === "wt" ? "wt" : "spec";
    if (kb.sourceMode === m) return;
    releaseAll();
    kb.sourceMode = m;
    for (const b of hostEl.querySelectorAll(".kb-src-btn")) {
      b.classList.toggle("on", b.dataset.kbsrc === m);
    }
    if (callbacks.onSourceModeChange) callbacks.onSourceModeChange(m);
  }
  for (const b of hostEl.querySelectorAll(".kb-src-btn")) {
    b.onclick = () => setSourceMode(b.dataset.kbsrc);
  }

  hostEl.querySelector("#kb-paste-btn").onclick = async () => {
    if (callbacks.onPasteClick) await callbacks.onPasteClick();
  };

  const toggleTextBar = (force) => {
    kb.textBarOpen = typeof force === "boolean" ? force : !kb.textBarOpen;
    elTextBar.classList.toggle("hidden", !kb.textBarOpen);
    if (kb.textBarOpen) elTextTitle.focus();
  };
  hostEl.querySelector("#kb-text-btn").onclick = () => toggleTextBar();
  hostEl.querySelector("#kb-text-cancel").onclick = () => toggleTextBar(false);

  const commitTextCard = () => {
    const title = elTextTitle.value.trim() || "The Truth Hz: Sound Was Here First";
    const body = elTextBody.value.trim();
    const card = renderTextCardRGBA(title, body);
    toggleTextBar(false);
    clearWaterfall();
    if (callbacks.onTextCard) callbacks.onTextCard({ title, body, ...card });
  };
  hostEl.querySelector("#kb-text-go").onclick = commitTextCard;
  elTextTitle.addEventListener("keydown", (e) => { if (e.key === "Enter") commitTextCard(); if (e.key === "Escape") toggleTextBar(false); });
  elTextBody.addEventListener("keydown", (e) => { if (e.key === "Enter") commitTextCard(); if (e.key === "Escape") toggleTextBar(false); });

  // Optional WebMIDI plug-and-play
  if (typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function") {
    navigator.requestMIDIAccess().then((access) => {
      const bindInputs = () => {
        let count = 0;
        for (const input of access.inputs.values()) {
          count++;
          input.onmidimessage = (ev) => {
            const [status, data1, data2] = ev.data || [];
            const cmd = status & 0xf0;
            if (cmd === 0x90 && data2 > 0) {
              triggerNote(data1, { legato: kb.activeMidi !== null });
            } else if (cmd === 0x80 || (cmd === 0x90 && data2 === 0)) {
              if (kb.activeMidi === data1) releaseNote(data1);
            }
          };
        }
        kb.midiInputs = count;
        elMidiPill.classList.toggle("hidden", count === 0);
        elMidiPill.textContent = `MIDI (${count})`;
      };
      bindInputs();
      access.onstatechange = bindInputs;
    }).catch(() => {});
  }

  buildKeys();

  return {
    state: kb,
    drawLiveStage,
    clearWaterfall,
    triggerNote,
    releaseNote,
    releaseAll,
    toggleTextBar,
    setSourceMode,
    setCollapsed(c) {
      kb.collapsed = !!c;
      hostEl.classList.toggle("collapsed", kb.collapsed);
    },
    renderTextCardRGBA,
  };
}
