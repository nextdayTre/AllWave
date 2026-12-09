// Minimal, tactile UI controller for studio/consensus.html
// One parent sine wave shaped directly by four regional option sine waves.

import {
  SURVEY_PRESETS,
  WAVE_CONFIG,
  buildCategoryPack,
  shapeCategoryWave,
  shiftVoteAmplitude,
  readWaveTally,
  evaluateRoomCapacity,
  createEntityContinuity,
  mintNextPollWave,
  nullTestWave,
  subtractMyWave,
  normalizeForPlayback,
  encodeWav16,
} from "../src/engine/consensus.js";
import { mountSuiteNav } from "./suite-nav.js";

const $ = (id) => document.getElementById(id);

const state = {
  presetId: "snack",
  pack: buildCategoryPack(SURVEY_PRESETS.snack),
  continuity: null,    // self-generative entity FM continuity chain & cumulative Trust Vector
  roomSize: 20,        // total_polled_users -> sets exact amplitude ceiling N * max_amp_choice
  peerVotes: [],       // simulated anonymous room votes
  myVoteId: null,      // your recorded/submitted choice
  shaped: null,        // live category wave (parent + votes)
  tally: null,
  capacity: null,
  view: "room",        // "room" | "start" | "trust" | "mine" | "diff" | "null"
  audioCtx: null,
  playStartMs: 0,
  animRaf: 0,
};

function ensureAudio() {
  if (!state.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) state.audioCtx = new Ctx({ sampleRate: WAVE_CONFIG.sr });
  }
  if (state.audioCtx && state.audioCtx.state === "suspended") {
    state.audioCtx.resume();
  }
  return state.audioCtx;
}

function playAudio(samples, animate = true, ceilingAmp = null) {
  if (!samples || !samples.length) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  const safe = normalizeForPlayback(samples, 0.85, ceilingAmp);
  const buf = ctx.createBuffer(1, safe.length, WAVE_CONFIG.sr);
  buf.copyToChannel(safe, 0);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();

  if (animate) {
    state.playStartMs = performance.now();
    cancelAnimationFrame(state.animRaf);
    const tick = () => {
      const elapsed = (performance.now() - state.playStartMs) / 1000;
      if (elapsed <= WAVE_CONFIG.durationSec) {
        drawMainWave(elapsed / WAVE_CONFIG.durationSec);
        state.animRaf = requestAnimationFrame(tick);
      } else {
        drawMainWave(-1);
      }
    };
    state.animRaf = requestAnimationFrame(tick);
  }
}

function downloadWav(samples, filename) {
  const bytes = encodeWav16(samples, WAVE_CONFIG.sr);
  const blob = new Blob([bytes], { type: "audio/wav" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function seedPeers(presetId) {
  if (presetId === "snack") {
    return [
      ...Array(5).fill("grapes"),
      ...Array(2).fill("cashews"),
      ...Array(3).fill("jelly"),
      ...Array(8).fill("cookies"),
    ];
  }
  // Trivia preset: show why truth is independent of popularity (crowd mostly picks wrong option!)
  return [
    ...Array(9).fill("tempo"),
    ...Array(3).fill("phase"),
    ...Array(2).fill("reverb"),
    ...Array(1).fill("bit"),
  ];
}

function rebuildRoom() {
  const all = state.peerVotes.slice();
  if (state.myVoteId) all.push(state.myVoteId);
  state.shaped = shapeCategoryWave(state.pack, all);
  state.tally = readWaveTally(state.pack, state.shaped);
  state.capacity = evaluateRoomCapacity(state.pack, state.shaped, state.roomSize);
  renderAll();
}

function getActiveWave() {
  const pack = state.pack;
  if (state.view === "start") {
    const fm = pack.hostFm;
    return {
      vis: pack.parent.vis,
      audio: pack.parent.audio,
      note: `Poll #${fm.seq} Starting Wave — ${fm.hostId} (FM ${fm.carrierHz} Hz · ${fm.modRatio}× · β ${fm.modIndex} · #${fm.fingerprint})`,
      hex: pack.parent.hexVector,
    };
  }
  if (state.view === "trust" && state.continuity) {
    const c = state.continuity;
    const count = c.history.length;
    return {
      vis: c.trustVis,
      audio: c.trustAudio,
      note: `Entity Trust Vector (Σ of ${count} continuous poll${count === 1 ? "" : "s"} by ${c.hostId}) — time-continuity prevents impersonation`,
      hex: c.trustHex,
    };
  }
  if (state.view === "mine") {
    if (!state.myVoteId) {
      return {
        vis: pack.parent.vis,
        audio: pack.parent.audio,
        note: "Tap any option below to record your personal sine wave",
        hex: "—",
      };
    }
    const opt = pack.byId[state.myVoteId];
    return {
      vis: opt.vis,
      audio: opt.audio,
      note: `Your personal archived wave (${opt.label} · ${opt.freqHz.toFixed(1)} Hz) — your validation artifact`,
      hex: opt.hexVector,
    };
  }
  if (state.view === "diff") {
    if (!state.myVoteId) {
      return {
        vis: state.shaped.vis,
        audio: state.shaped.audio,
        note: "Cast a vote first to compare (Room − Mine)",
        hex: state.shaped.hexVector,
      };
    }
    const diff = subtractMyWave(pack, state.shaped, state.myVoteId);
    const lbl = pack.byId[state.myVoteId].label;
    return {
      vis: diff.vis,
      audio: diff.audio,
      note: `Personal audit (Room − Mine): ${lbl} drops cleanly ${diff.countBefore} → ${diff.countAfter}`,
      hex: state.shaped.hexVector,
    };
  }
  if (state.view === "null" && pack.preset.mode === "trivia") {
    const res = nullTestWave(pack, state.shaped, { myOptionId: state.myVoteId });
    if (state.myVoteId && res) {
      return {
        vis: res.personalResidualVis,
        audio: res.personalResidualAudio,
        note: res.personalCorrect
          ? `Ø Personal Check (Mine − Answer): FLAT ZERO LINE & SILENCE — your answer (${res.correctLabel}) is right!`
          : `Ø Personal Check (Mine − Answer): non-zero wave remains — independent of room popularity`,
        hex: res.personalCorrect ? "8888888888888888" : state.shaped.hexVector,
      };
    }
    if (res) {
      return {
        vis: res.roomResidualVis,
        audio: res.roomResidualAudio,
        note: `Ø Room Check (Room − ${res.nCorrect}×Answer): ${res.correctLabel} flattened to parent; other responses remain`,
        hex: state.shaped.hexVector,
      };
    }
  }
  return {
    vis: state.shaped.vis,
    audio: state.shaped.audio,
    note: `Parent sine wave shaped naturally by ${state.tally.total} anonymous responses`,
    hex: state.shaped.hexVector,
  };
}

function drawMainWave(playFrac = -1) {
  const canvas = $("wave-canvas");
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  const mid = h * 0.5;
  const active = getActiveWave();
  const vis = active.vis;
  const parent = state.pack.parent.vis;

  ctx.clearRect(0, 0, w, h);

  // Subtle region dividers (4 regions across the category wave)
  ctx.strokeStyle = "rgba(164, 198, 214, 0.1)";
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    const x = Math.round((w * i) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }

  // Zero centerline
  ctx.strokeStyle = "rgba(164, 198, 214, 0.14)";
  ctx.beginPath();
  ctx.moveTo(0, mid + 0.5);
  ctx.lineTo(w, mid + 0.5);
  ctx.stroke();

  // Room-capacity ceiling scaling:
  // For room views, anchor Y-axis to ±(parentAmp + total_polled_users * max_amp_choice)
  // so participation progress and headroom stay visually honest (no misleading auto-zoom).
  const cap = state.capacity;
  const isRoomScale = state.view === "room" || state.view === "diff";
  let visPeak = 0.2;
  for (let i = 0; i < vis.length; i++) {
    const a = Math.abs(vis[i]);
    if (a > visPeak) visPeak = a;
  }
  const refCeiling = isRoomScale ? Math.max(cap.visualCeiling, visPeak) : visPeak;
  const yScale = (h * 0.42) / refCeiling;

  // Draw ±A_max headroom ceiling rails on room views
  if (isRoomScale) {
    const railYTop = mid - cap.visualCeiling * yScale;
    const railYBot = mid + cap.visualCeiling * yScale;
    ctx.save();
    ctx.strokeStyle = cap.status === "OVERFLOW"
      ? "rgba(242, 100, 125, 0.55)"
      : cap.status === "COMPLETE"
        ? "rgba(56, 212, 122, 0.42)"
        : "rgba(164, 198, 214, 0.22)";
    ctx.setLineDash([3, 5]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, railYTop);
    ctx.lineTo(w, railYTop);
    ctx.moveTo(0, railYBot);
    ctx.lineTo(w, railYBot);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = cap.status === "OVERFLOW" ? "#f2647d" : "rgba(142, 163, 179, 0.72)";
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillText(`+A_max (${cap.polledUsers} × a)`, 8, Math.max(12, railYTop - 4));
    ctx.restore();
  }

  // Faint dashed Parent Sine Wave ghost underneath (shows the neutral category baseline)
  ctx.save();
  ctx.strokeStyle = "rgba(142, 163, 179, 0.26)";
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  for (let i = 0; i < parent.length; i++) {
    const x = (i / (parent.length - 1)) * w;
    const y = mid - parent[i] * yScale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();

  // Primary glowing emerald 1D BitWave line
  ctx.save();
  ctx.strokeStyle = "#38d47a";
  ctx.lineWidth = 2.4;
  ctx.shadowColor = "rgba(56, 212, 122, 0.65)";
  ctx.shadowBlur = 10;
  ctx.beginPath();
  for (let i = 0; i < vis.length; i++) {
    const x = (i / (vis.length - 1)) * w;
    const y = mid - vis[i] * yScale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();

  // Optional playhead sweep
  if (playFrac >= 0 && playFrac <= 1) {
    const px = playFrac * w;
    ctx.save();
    ctx.strokeStyle = "rgba(72, 201, 240, 0.85)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
    ctx.restore();
  }

  $("view-note").textContent = active.note;
  $("hex-vector").textContent = active.hex;
}

function drawMiniWave(canvas, opt) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  const mid = h * 0.5;
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = "rgba(164, 198, 214, 0.14)";
  ctx.beginPath();
  ctx.moveTo(0, mid + 0.5);
  ctx.lineTo(w, mid + 0.5);
  ctx.stroke();

  ctx.strokeStyle = "#38d47a";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  const cycles = opt.optionIndex + 3;
  for (let x = 0; x < w; x++) {
    const u = x / (w - 1);
    const env = 0.5 * (1 - Math.cos(2 * Math.PI * u));
    const y = mid - Math.sin(2 * Math.PI * cycles * u) * env * (h * 0.38);
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function renderAll() {
  const preset = state.pack.preset;
  const cap = state.capacity;
  const fm = state.pack.hostFm;
  const nPolls = state.continuity ? state.continuity.history.length : 1;
  $("prompt-title").textContent = preset.title;
  $("prompt-sub").textContent = preset.prompt;
  $("host-fm-meta").textContent = `Poll #${nPolls} · FM ${fm.carrierHz} Hz · ${fm.modRatio}× · β ${fm.modIndex} · #${fm.fingerprint}`;

  const pill = $("room-pill");
  const pct = Math.round(cap.participationRatio * 100);
  pill.classList.remove("complete", "overflow");
  if (cap.status === "COMPLETE") {
    pill.classList.add("complete");
    pill.textContent = `${cap.totalResponses} / ${cap.polledUsers} polled · Complete (100%)`;
  } else if (cap.status === "OVERFLOW") {
    pill.classList.add("overflow");
    pill.textContent = `${cap.totalResponses} / ${cap.polledUsers} polled · Overflow (${pct}%)`;
  } else {
    pill.textContent = `${cap.totalResponses} / ${cap.polledUsers} polled (${pct}%)`;
  }

  $("tab-null").classList.toggle("hidden", preset.mode !== "trivia");
  if (preset.mode !== "trivia" && state.view === "null") state.view = "room";

  document.querySelectorAll(".view-btn").forEach((b) => {
    b.classList.toggle("on", b.dataset.view === state.view);
  });

  // Region strip directly beneath the 4 regions of the category wave
  $("region-strip").innerHTML = state.pack.options.map((opt) => {
    const cnt = state.tally.counts[opt.optionId] || 0;
    const isMine = state.myVoteId === opt.optionId;
    return `
      <div class="region-cell${isMine ? " mine" : ""}">
        <span class="region-name">${opt.label}${isMine ? " · You" : ""}</span>
        <span class="region-meta">${cnt} (${opt.freqHz.toFixed(0)} Hz)</span>
      </div>
    `;
  }).join("");

  // Trivia independence banner
  const banner = $("trivia-banner");
  if (preset.mode === "trivia") {
    const res = nullTestWave(state.pack, state.shaped, { myOptionId: state.myVoteId });
    const popularId = state.tally.winners[0];
    const popularLabel = popularId ? state.pack.byId[popularId].label : "—";
    banner.classList.remove("hidden", "ok");
    if (state.myVoteId && res.personalCorrect) {
      banner.classList.add("ok");
      banner.innerHTML = `<strong>Null Check Passed (0):</strong> Your wave cancels the answer key (<em>${res.correctLabel}</em>) to a flat silent line — even while the crowd shaped the category wave toward <em>${popularLabel}</em>.`;
    } else if (state.myVoteId) {
      banner.innerHTML = `<strong>Correct Answer Is Independent of Popularity:</strong> Crowd favorite is <em>${popularLabel}</em>, while the independent answer wave is <em>${res.correctLabel}</em> (${res.nCorrect}/${res.totalVotes} matched). Tap <strong>&Oslash; Check Answer</strong> to see the residual.`;
    } else {
      banner.innerHTML = `<strong>Trivia Mode:</strong> Tap an option below — correctness is tested via <strong>&Oslash; Null</strong> against the independent answer wave, regardless of which region is tallest.`;
    }
  } else {
    banner.classList.add("hidden");
  }

  // Option cards
  const grid = $("options-grid");
  grid.innerHTML = state.pack.options.map((opt) => {
    const cnt = state.tally.counts[opt.optionId] || 0;
    const isMine = state.myVoteId === opt.optionId;
    const hint = isMine
      ? "Recorded & submitted"
      : state.myVoteId
        ? "Tap to shift amplitude here"
        : "Tap to record & submit";
    return `
      <button type="button" class="opt-card${isMine ? " picked" : ""}" data-id="${opt.optionId}">
        <div class="opt-top">
          <span class="opt-label">${opt.label}</span>
          <span class="opt-count">${cnt}</span>
        </div>
        <canvas class="mini-wave" width="180" height="44" data-mini="${opt.optionId}"></canvas>
        <span class="opt-hint">${hint}</span>
      </button>
    `;
  }).join("");

  grid.querySelectorAll("canvas.mini-wave").forEach((cv) => {
    drawMiniWave(cv, state.pack.byId[cv.dataset.mini]);
  });

  $("btn-play-mine").disabled = !state.myVoteId;
  $("btn-dl-mine").disabled = !state.myVoteId;

  drawMainWave(-1);
}

// --- Events ---
function initHostChain(hostId, presetId) {
  const preset = SURVEY_PRESETS[presetId];
  state.continuity = createEntityContinuity(hostId);
  const first = mintNextPollWave(state.continuity, {
    questionId: `${preset.id}-1`,
    timestampMs: Date.now(),
  });
  state.pack = buildCategoryPack(preset, undefined, { hostFm: first.hostFm });
}

function switchPreset(presetId) {
  state.presetId = presetId;
  const preset = SURVEY_PRESETS[presetId];
  initHostChain(preset.hostId, presetId);
  $("inp-host").value = state.pack.hostFm.hostId;
  state.peerVotes = seedPeers(presetId);
  state.myVoteId = null;
  state.view = "room";
  $("mode-snack").classList.toggle("on", presetId === "snack");
  $("mode-trivia").classList.toggle("on", presetId === "trivia");
  rebuildRoom();
}

$("inp-host").addEventListener("input", (e) => {
  const nextHost = e.target.value.trim() || "Room Host";
  initHostChain(nextHost, state.presetId);
  rebuildRoom();
});

$("btn-next-poll").addEventListener("click", () => {
  const preset = SURVEY_PRESETS[state.presetId];
  const entry = mintNextPollWave(state.continuity, {
    questionId: `${preset.id}-${state.continuity.history.length + 1}`,
    timestampMs: Date.now(),
  });
  state.pack = buildCategoryPack(preset, undefined, { hostFm: entry.hostFm });
  state.peerVotes = [];
  state.myVoteId = null;
  rebuildRoom();
  playAudio(state.pack.parent.audio, true);
});

$("btn-play-start").addEventListener("click", () => {
  playAudio(state.pack.parent.audio, true);
});

$("btn-dl-start").addEventListener("click", () => {
  const fm = state.pack.hostFm;
  downloadWav(state.pack.parent.audio, `starting-wave-${state.presetId}-${fm.fingerprint}.wav`);
});

$("mode-snack").addEventListener("click", () => switchPreset("snack"));
$("mode-trivia").addEventListener("click", () => switchPreset("trivia"));

$("options-grid").addEventListener("click", (e) => {
  const card = e.target.closest(".opt-card");
  if (!card) return;
  const nextId = card.dataset.id;
  const prevId = state.myVoteId;

  if (prevId === nextId) {
    // Re-tapping your own option simply replays your archived personal wave
    playAudio(state.pack.byId[nextId].audio, true);
    return;
  }

  // Shift your amplitude directly from the old region to the new region on the live category wave!
  state.shaped = shiftVoteAmplitude(state.pack, state.shaped, prevId, nextId);
  state.myVoteId = nextId;
  state.tally = readWaveTally(state.pack, state.shaped);
  state.capacity = evaluateRoomCapacity(state.pack, state.shaped, state.roomSize);
  renderAll();
  playAudio(state.pack.byId[nextId].audio, true);
});

document.querySelectorAll(".view-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.view = btn.dataset.view;
    renderAll();
    const isRoom = state.view === "room" || state.view === "diff";
    playAudio(getActiveWave().audio, true, isRoom ? state.capacity.visualCeiling : null);
  });
});

$("btn-play").addEventListener("click", () => {
  const isRoom = state.view === "room" || state.view === "diff";
  playAudio(getActiveWave().audio, true, isRoom ? state.capacity.visualCeiling : null);
});

$("btn-play-mine").addEventListener("click", () => {
  if (!state.myVoteId) return;
  playAudio(state.pack.byId[state.myVoteId].audio, true);
});

$("btn-dl-mine").addEventListener("click", () => {
  if (!state.myVoteId) return;
  const opt = state.pack.byId[state.myVoteId];
  downloadWav(opt.audio, `my-vote-${opt.optionId}.wav`);
});

$("btn-dl-room").addEventListener("click", () => {
  downloadWav(state.shaped.audio, `category-wave-${state.presetId}.wav`);
});

$("sel-room-size").addEventListener("change", (e) => {
  state.roomSize = Math.max(1, Number(e.target.value) || 20);
  rebuildRoom();
});

$("btn-add-peers").addEventListener("click", () => {
  const opts = state.pack.options;
  for (let i = 0; i < 5; i++) {
    const pick = opts[Math.floor(Math.random() * opts.length)].optionId;
    state.peerVotes.push(pick);
  }
  rebuildRoom();
  playAudio(state.shaped.audio, true, state.capacity.visualCeiling);
});

$("btn-fill-room").addEventListener("click", () => {
  const remaining = Math.max(0, state.capacity.remainingUsers);
  const opts = state.pack.options;
  for (let i = 0; i < remaining; i++) {
    const pick = opts[Math.floor(Math.random() * opts.length)].optionId;
    state.peerVotes.push(pick);
  }
  rebuildRoom();
  playAudio(state.shaped.audio, true, state.capacity.visualCeiling);
});

$("btn-reset").addEventListener("click", () => {
  state.peerVotes = [];
  state.myVoteId = null;
  state.view = "room";
  rebuildRoom();
});

// Boot cleanly on "Favorite Snack"
mountSuiteNav($("suite-nav-mount"), { activeSurface: "consensus", showSurfaceTabs: true, collapseMd: true });
switchPreset("snack");
