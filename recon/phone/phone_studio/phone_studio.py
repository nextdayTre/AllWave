#!/usr/bin/env python3
"""Phone Studio -- the Termux proof of concept (camera roll -> synth).

Pipeline Studio's compute loop, re-hosted for a phone: a stdlib HTTP server
that serves ONE embedded mobile web page. The page's file picker opens the
Android camera roll; the chosen photo is downscaled client-side, POSTed to
this server (running locally in Termux), pushed through the exact same
pipeline as the desktop studio (preprocess -> synthesize -> STFT ->
metrics), and the page gets back a playable WAV + the spectrogram /
round-trip / encoded views + the legibility numbers.

Mirrors the desktop studio's view_audio adoptions (2026-07-17): a display
dict (gate/colormap/linear-log axis/manual Hz band) rides /render, and a
/relight endpoint re-colors the cached last render without re-synthesizing
(pipeline_studio.relight(), re-hosted). Client-side: waveform<->spectrogram
blend via layered images, and a snap-to-timestamp cursor (type a time or
tap the plot).

    python phone_studio.py            # then open http://127.0.0.1:8765
    python phone_studio.py --host 0.0.0.0   # reachable from other devices

Zero new dependencies (numpy + Pillow + stdlib), same rule as the desktop
studio. No tkinter, no winsound -- the browser is the UI and the audio
device. All DSP comes from pipeline/ + harmor/ verbatim; this file is HTTP
plumbing plus one HTML string.

Termux setup (see README_TERMUX.md): pkg install python python-numpy
python-pillow, unzip, run, open Chrome on the same phone.
"""

from __future__ import annotations

import argparse
import base64
import dataclasses
import io
import json
import threading
import time
import wave
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
from PIL import Image

from harmor.display import colormaps, waveform
from harmor.display.spectrogram import SpectrogramParams
from pipeline.decode import human_view, reconstruct
from pipeline.metrics import evaluate
from pipeline.preprocess import EncodeParams, plane_from_array
from pipeline.synth import synthesize

SR = 44100
FFT_CHOICES = (1024, 2048, 4096, 8192)

# Last full render, kept so /relight can re-color without re-synthesizing
# (mirrors pipeline_studio.relight(); single-user PoC, one slot is enough).
_LAST_LOCK = threading.Lock()
_LAST: dict | None = None            # {"ep": EncodedPlane, "audio": ndarray}


# --- pure compute path (bytes in, dict out; no HTTP below this line) ---------

def build_enc(raw: dict) -> EncodeParams:
    """Merge a request's params dict into EncodeParams, rejecting unknowns."""
    raw = dict(raw or {})
    valid = {f.name for f in dataclasses.fields(EncodeParams)}
    unknown = set(raw) - valid
    if unknown:
        raise ValueError(f"unknown param(s): {sorted(unknown)}")
    for k in ("rows", "seed"):
        if k in raw:
            raw[k] = int(raw[k])
    return EncodeParams(**raw)


DISPLAY_KEYS = ("gate_db", "colormap", "freq_scale", "auto_band",
                "f_view_min", "f_view_max")


def build_display(raw: dict) -> dict:
    """Validate a request's display dict (the view_audio adoptions).

    Mirrors pipeline_studio.DisplayParams: display-only knobs for the
    colorize path -- they never touch synthesis or metrics.
    """
    raw = dict(raw or {})
    unknown = set(raw) - set(DISPLAY_KEYS)
    if unknown:
        raise ValueError(f"unknown display param(s): {sorted(unknown)}")
    d = {
        "gate_db": float(raw.get("gate_db", -120.0)),
        "colormap": str(raw.get("colormap", colormaps.DEFAULT)),
        "freq_scale": str(raw.get("freq_scale", "linear")),
        "auto_band": bool(raw.get("auto_band", True)),
        "f_view_min": float(raw.get("f_view_min", 0.0)),
        "f_view_max": float(raw.get("f_view_max", 0.0)),
    }
    if d["colormap"] not in colormaps.available():
        raise ValueError(f"unknown colormap {d['colormap']!r}")
    if d["freq_scale"] not in ("linear", "log"):
        raise ValueError("freq_scale must be 'linear' or 'log'")
    return d


def display_spec(fft: int, d: dict) -> SpectrogramParams:
    """Analysis params (fft/overlap) + display fields folded in."""
    return SpectrogramParams(fft_size=int(fft), overlap=8,
                             gate_db=d["gate_db"], colormap=d["colormap"],
                             freq_scale=d["freq_scale"],
                             f_view_min=d["f_view_min"],
                             f_view_max=d["f_view_max"])


def wav_bytes(audio: np.ndarray, sr: int) -> bytes:
    """16-bit mono WAV in memory (same quantization as harmor.wavio)."""
    pcm = (np.clip(audio, -1.0, 1.0) * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def png_b64(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def plane_png(plane: np.ndarray) -> Image.Image:
    """Grayscale view of a [P, C] plane (row 0 = partial 1 = bottom)."""
    return Image.fromarray(
        (np.clip(np.flipud(plane), 0, 1) * 255).astype(np.uint8)).convert("RGB")


def render_request(body: dict, sr: int = SR) -> dict:
    """One camera-roll round trip: image bytes -> audio + views + metrics.

    Mirrors pipeline_studio.compute() exactly, except the source arrives as
    uploaded bytes (plane_from_array) instead of a file path, and the result
    is JSON-ready (b64 WAV + b64 PNGs) instead of live objects.
    """
    t0 = time.perf_counter()

    b64 = body.get("image_b64") or ""
    if "," in b64[:64]:                       # strip a data-URL prefix if present
        b64 = b64.split(",", 1)[1]
    if not b64:
        raise ValueError("missing 'image_b64'")
    img = Image.open(io.BytesIO(base64.b64decode(b64))).convert("L")
    gray = np.asarray(img, dtype=np.float64) / 255.0

    enc = build_enc(body.get("params"))
    disp = build_display(body.get("display"))
    fft = int(body.get("fft", 2048))
    if fft not in FFT_CHOICES:
        raise ValueError(f"fft must be one of {FFT_CHOICES}")
    preview_s = float(body.get("preview_s", 0.0))

    ep = plane_from_array(gray, enc)
    previewed = False
    if preview_s > 0:
        c_max = max(8, int(round(preview_s * enc.pps)))
        if c_max < ep.plane.shape[1]:
            ep = replace(ep, plane=np.ascontiguousarray(ep.plane[:, :c_max]))
            previewed = True

    audio = synthesize(ep, sr=sr)
    spec = display_spec(fft, disp)
    recon = reconstruct(audio, sr, ep, spec)
    report = evaluate(ep, recon)              # no OCR on the phone loop
    spec_img = human_view(audio, sr, ep, spec, auto_view=disp["auto_band"])
    wave_img = waveform.render(audio, spec_img.width, spec_img.height)

    global _LAST
    with _LAST_LOCK:
        _LAST = {"ep": ep, "audio": audio}

    metrics = {k: (None if v is None else float(v))
               for k, v in dataclasses.asdict(report).items()}
    return {
        "ok": True,
        "seq": body.get("seq", 0),
        "metrics": metrics,
        "wav_b64": base64.b64encode(wav_bytes(audio, sr)).decode("ascii"),
        "images": {
            "spectrogram": png_b64(spec_img),
            "waveform": png_b64(wave_img),
            "roundtrip": png_b64(plane_png(recon)),
            "encoded": png_b64(plane_png(ep.plane)),
        },
        "elapsed_s": time.perf_counter() - t0,
        "duration_s": float(ep.duration),
        "cols": int(ep.plane.shape[1]),
        "rows": int(ep.plane.shape[0]),
        "inverted": bool(ep.inverted),
        "previewed": previewed,
        "source_size": list(img.size),
    }


def relight_request(body: dict, sr: int = SR) -> dict:
    """Display-only re-color of the last render (gate/colormap/scale/band).

    Mirrors pipeline_studio.relight(): no preprocess, no synthesis, no
    metrics -- one STFT + colorize on the cached audio. Raises LookupError
    (-> HTTP 409) when nothing has been rendered yet; the page then falls
    back to a full /render.
    """
    with _LAST_LOCK:
        last = _LAST
    if last is None:
        raise LookupError("nothing rendered yet")
    t0 = time.perf_counter()
    disp = build_display(body.get("display"))
    fft = int(body.get("fft", 2048))
    if fft not in FFT_CHOICES:
        raise ValueError(f"fft must be one of {FFT_CHOICES}")
    spec = display_spec(fft, disp)
    img = human_view(last["audio"], sr, last["ep"], spec,
                     auto_view=disp["auto_band"])
    return {
        "ok": True,
        "seq": body.get("seq", 0),
        "spectrogram": png_b64(img),
        "elapsed_s": time.perf_counter() - t0,
    }


# --- the page ----------------------------------------------------------------

PAGE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>Harmor — Phone Studio</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; margin: 0; }
  body { background:#101216; color:#d8dce4; font:15px/1.45 system-ui, sans-serif;
         padding:10px 10px 40px; }
  h1 { font-size:17px; margin-bottom:2px; }
  #status { color:#8a93a5; font-size:13px; min-height:18px; }
  .card { background:#181b22; border:1px solid #262b36; border-radius:10px;
          padding:10px; margin-top:10px; }
  #viewwrap { position:relative; background:#000; border-radius:6px;
              min-height:120px; overflow:hidden; }
  #viewimg { width:100%; display:block; image-rendering:pixelated;
             position:relative; }
  #waveimg { position:absolute; inset:0; width:100%; height:100%;
             image-rendering:pixelated; display:none; }
  #cursor { position:absolute; top:0; bottom:0; width:0;
            border-left:1px solid #fff; display:none; pointer-events:none; }
  #cursorlabel { position:absolute; top:2px; left:3px; font-size:11px;
                 color:#fff; background:rgba(0,0,0,.55); padding:0 3px;
                 border-radius:3px; white-space:nowrap; }
  .gorow { display:flex; gap:6px; margin-top:8px; }
  .gorow input { flex:1; background:#1e2330; color:#d8dce4; border:1px solid #2c3342;
                 border-radius:6px; padding:6px 8px; font-size:14px; min-width:0; }
  .gorow button { padding:6px 12px; font-size:13px; border-radius:7px;
                  border:1px solid #2c3342; background:#1e2330; color:#aab3c5; }
  .tabs { display:flex; gap:6px; margin-bottom:8px; flex-wrap:wrap; }
  .tabs button { flex:1; padding:7px 4px; font-size:13px; border-radius:7px;
                 border:1px solid #2c3342; background:#1e2330; color:#aab3c5; }
  .tabs button.on { background:#2f6fed; border-color:#2f6fed; color:#fff; }
  audio { width:100%; margin-top:8px; }
  #metrics { font-size:13px; color:#9fd0a0; margin-top:8px; white-space:pre-wrap;
             font-variant-numeric:tabular-nums; }
  label.row { display:grid; grid-template-columns: 9.5em 1fr 4em; align-items:center;
              gap:8px; padding:6px 0; font-size:13.5px; }
  label.row span.val { text-align:right; color:#7fb2ff; font-variant-numeric:tabular-nums; }
  input[type=range] { width:100%; accent-color:#2f6fed; height:28px; }
  select { background:#1e2330; color:#d8dce4; border:1px solid #2c3342;
           border-radius:6px; padding:5px; font-size:13.5px; }
  #pick { display:block; width:100%; padding:12px; font-size:16px; font-weight:600;
          border-radius:9px; border:0; background:#2f6fed; color:#fff; }
  .sect { color:#8a93a5; font-size:12px; text-transform:uppercase;
          letter-spacing:.08em; margin:10px 0 2px; }
</style>
</head>
<body>
<h1>Harmor — Phone Studio</h1>
<div id="status">pick a photo from your camera roll to begin</div>

<div class="card">
  <button id="pick">Pick image from camera roll…</button>
  <input id="file" type="file" accept="image/*" hidden>
</div>

<div class="card">
  <div class="tabs" id="tabs">
    <button data-v="spectrogram" class="on">Spec</button>
    <button data-v="roundtrip">Round</button>
    <button data-v="encoded">Enc</button>
    <button data-v="source">Src</button>
  </div>
  <div id="viewwrap">
    <img id="waveimg" alt="">
    <img id="viewimg" alt="">
    <div id="cursor"><span id="cursorlabel"></span></div>
  </div>
  <label class="row">wave&harr;spec<input type="range" id="blend" min="0" max="100" step="1" value="100"><span class="val"></span></label>
  <div class="gorow">
    <input id="goto" placeholder="go to: SS or MM:SS">
    <button id="gobtn">Go</button>
    <button id="clearbtn">Clear</button>
  </div>
  <audio id="player" controls></audio>
  <div id="metrics"></div>
</div>

<div class="card" id="knobs">
  <div class="sect">Audio geometry</div>
  <label class="row">f0 (Hz)<input type="range" id="f0" min="20" max="220" step="0.01" value="65.41"><span class="val"></span></label>
  <label class="row">freq div<input type="range" id="freq_div" min="1" max="8" step="1" value="4"><span class="val"></span></label>
  <label class="row">px/sec<input type="range" id="pps" min="30" max="300" step="1" value="174"><span class="val"></span></label>
  <label class="row">rows<input type="range" id="rows" min="64" max="516" step="4" value="516"><span class="val"></span></label>
  <label class="row">level<input type="range" id="level" min="0.1" max="2" step="0.05" value="1"><span class="val"></span></label>
  <div class="sect">Shaping</div>
  <label class="row">gamma<input type="range" id="gamma" min="0.3" max="3" step="0.05" value="1"><span class="val"></span></label>
  <label class="row">binarize<input type="range" id="binarize" min="0" max="0.95" step="0.05" value="0"><span class="val"></span></label>
  <label class="row">invert<select id="invert"><option>auto</option><option>on</option><option>off</option></select><span class="val"></span></label>
  <div class="sect">Display (view_audio)</div>
  <label class="row">colormap<select id="colormap">__CMAP_OPTIONS__</select><span class="val"></span></label>
  <label class="row">gate dB<input type="range" id="gate_db" min="-120" max="0" step="1" value="-120"><span class="val"></span></label>
  <label class="row">freq scale<select id="freq_scale"><option>linear</option><option>log</option></select><span class="val"></span></label>
  <label class="row">auto band<select id="auto_band"><option>on</option><option>off</option></select><span class="val"></span></label>
  <label class="row">view min Hz<input type="range" id="f_view_min" min="0" max="22050" step="50" value="0"><span class="val"></span></label>
  <label class="row">view max Hz<input type="range" id="f_view_max" min="0" max="22050" step="50" value="0"><span class="val"></span></label>
  <div class="sect">Analysis / loop speed</div>
  <label class="row">FFT<select id="fft"><option>1024</option><option selected>2048</option><option>4096</option><option>8192</option></select><span class="val"></span></label>
  <label class="row">preview sec<input type="range" id="preview_s" min="0" max="12" step="0.5" value="4"><span class="val"></span></label>
  <label class="row">upload width<input type="range" id="maxw" min="200" max="2000" step="50" value="800"><span class="val"></span></label>
</div>

<script>
const $ = id => document.getElementById(id);
const KNOBS = ["f0","freq_div","pps","rows","level","gamma","binarize","invert","fft","preview_s","maxw"];
const DKNOBS = ["colormap","gate_db","freq_scale","auto_band","f_view_min","f_view_max"];
let srcDataURL = null, srcName = "";
let view = "spectrogram", images = {}, duration = 0, cursorT = null;
let seq = 0, inflight = false, pending = false, timer = null;
let rseq = 0, rinflight = false, rpending = false, rtimer = null;

function label(el){
  const v = el.parentElement && el.parentElement.querySelector(".val");
  if (v) v.textContent = el.value;
}
KNOBS.forEach(id => {
  const el = $(id);
  label(el);
  el.addEventListener("input", () => { label(el); schedule(); });
  el.addEventListener("change", () => { label(el); schedule(); });
});
DKNOBS.forEach(id => {                    // display knobs: relight, not re-render
  const el = $(id);
  label(el);
  el.addEventListener("input", () => { label(el); scheduleRelight(); });
  el.addEventListener("change", () => { label(el); scheduleRelight(); });
});
$("blend").addEventListener("input", () => { label($("blend")); applyBlend(); });

$("pick").onclick = () => $("file").click();
$("file").onchange = e => {
  const f = e.target.files[0];
  if (!f) return;
  srcName = f.name;
  const r = new FileReader();
  r.onload = () => loadImage(r.result);
  r.readAsDataURL(f);
};

function loadImage(dataURL){
  const im = new Image();
  im.onload = () => {
    const maxw = +$("maxw").value;
    const s = Math.min(1, maxw / im.width);
    const c = document.createElement("canvas");
    c.width = Math.max(8, Math.round(im.width * s));
    c.height = Math.max(8, Math.round(im.height * s));
    c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
    srcDataURL = c.toDataURL("image/jpeg", 0.92);
    $("status").textContent = srcName + " — " + c.width + "×" + c.height + " uploaded px";
    render();
  };
  im.src = dataURL;
}

function schedule(){
  clearTimeout(timer);
  timer = setTimeout(render, 400);
}

function displayParams(){
  return {
    colormap: $("colormap").value,
    gate_db: +$("gate_db").value,
    freq_scale: $("freq_scale").value,
    auto_band: $("auto_band").value === "on",
    f_view_min: +$("f_view_min").value,
    f_view_max: +$("f_view_max").value,
  };
}

function scheduleRelight(){
  if (!images.spectrogram){ schedule(); return; }   // nothing cached yet
  clearTimeout(rtimer);
  rtimer = setTimeout(relight, 250);
}

async function relight(){                 // display-only re-color (no synth)
  if (rinflight){ rpending = true; return; }
  rinflight = true;
  const my = ++rseq;
  $("status").textContent = "recoloring…";
  try {
    const resp = await fetch("/relight", {method:"POST", body: JSON.stringify(
      {seq: my, fft: +$("fft").value, display: displayParams()})});
    const j = await resp.json();
    if (!resp.ok || !j.ok) throw new Error(j.error || resp.status);
    if (my === rseq){
      images.spectrogram = j.spectrogram;
      if (view === "spectrogram") setView(view);
      $("status").textContent = "recolored — " + j.elapsed_s.toFixed(2) + " s";
    }
  } catch (err) {
    $("status").textContent = "display error: " + err.message;
  } finally {
    rinflight = false;
    if (rpending){ rpending = false; scheduleRelight(); }
  }
}

async function render(){
  if (!srcDataURL) return;
  if (inflight){ pending = true; return; }
  inflight = true;
  const my = ++seq;
  $("status").textContent = "rendering…";
  const body = {
    seq: my,
    image_b64: srcDataURL,
    fft: +$("fft").value,
    preview_s: +$("preview_s").value,
    display: displayParams(),
    params: {
      f0: +$("f0").value, freq_div: +$("freq_div").value, pps: +$("pps").value,
      rows: +$("rows").value, level: +$("level").value, gamma: +$("gamma").value,
      binarize: +$("binarize").value, invert: $("invert").value,
    },
  };
  try {
    const resp = await fetch("/render", {method:"POST", body: JSON.stringify(body)});
    const j = await resp.json();
    if (!resp.ok || !j.ok) throw new Error(j.error || resp.status);
    if (my === seq) show(j);
  } catch (err) {
    $("status").textContent = "error: " + err.message;
  } finally {
    inflight = false;
    if (pending){ pending = false; schedule(); }
  }
}

function show(j){
  images = j.images;
  duration = j.duration_s;
  setView(view);
  const old = $("player").src;
  const bin = Uint8Array.from(atob(j.wav_b64), ch => ch.charCodeAt(0));
  $("player").src = URL.createObjectURL(new Blob([bin], {type:"audio/wav"}));
  if (old) URL.revokeObjectURL(old);
  const m = j.metrics;
  $("metrics").textContent =
    "SSIM " + m.ssim.toFixed(3) + "   PSNR " + m.psnr_db.toFixed(1) + " dB   NCC " + m.ncc.toFixed(3) +
    "\n" + j.duration_s.toFixed(2) + " s audio" + (j.previewed ? " (preview crop)" : "") +
    "   " + Math.round(m.density_px_per_s) + " px/s   " + Math.round(m.bandwidth_hz) + " Hz band" +
    "\nrendered " + j.rows + "×" + j.cols + (j.inverted ? "  inverted" : "") +
    "  in " + j.elapsed_s.toFixed(1) + " s";
  $("status").textContent = "done — " + j.elapsed_s.toFixed(1) + " s";
}

function setView(v){
  view = v;
  document.querySelectorAll("#tabs button").forEach(b =>
    b.classList.toggle("on", b.dataset.v === v));
  $("viewimg").src = v === "source" ? (srcDataURL || "")
                                    : ("data:image/png;base64," + (images[v] || ""));
  applyBlend();
  updateCursor();
}
document.querySelectorAll("#tabs button").forEach(b =>
  b.onclick = () => setView(b.dataset.v));

function applyBlend(){                    // spec layered over the waveform
  const a = +$("blend").value / 100;
  const useWave = view === "spectrogram" && images.waveform && a < 1;
  $("waveimg").style.display = useWave ? "block" : "none";
  if (useWave) $("waveimg").src = "data:image/png;base64," + images.waveform;
  $("viewimg").style.opacity = (view === "spectrogram" && useWave) ? a : 1;
}

// --- snap-to-timestamp cursor: type a time or tap the plot -------------------
function fmtTime(t){
  const m = Math.floor(t / 60), s = t - m * 60;
  return m + ":" + s.toFixed(3).padStart(6, "0");
}
function parseTimecode(txt){              // SS | MM:SS | HH:MM:SS (.ms ok)
  const parts = txt.trim().split(":");
  if (!txt.trim() || parts.length > 3) throw new Error("use SS, MM:SS or HH:MM:SS");
  let t = 0;
  for (const p of parts){
    if (p.trim() === "" || isNaN(+p) || +p < 0) throw new Error("bad field '" + p + "'");
    t = t * 60 + +p;
  }
  return t;
}
function setCursor(t){
  cursorT = t;
  updateCursor();
}
function updateCursor(){
  const c = $("cursor");
  if (cursorT === null || view === "source" || duration <= 0){
    c.style.display = "none";
    return;
  }
  const frac = Math.min(Math.max(cursorT / duration, 0), 1);
  c.style.display = "block";
  c.style.left = (frac * 100) + "%";
  $("cursorlabel").textContent = fmtTime(cursorT);
}
$("gobtn").onclick = () => {
  try {
    const t = parseTimecode($("goto").value);
    if (t > duration + 1e-6) throw new Error("past end (" + duration.toFixed(2) + " s)");
    setCursor(t);
    $("status").textContent = "cursor @ " + fmtTime(t);
  } catch (err) {
    $("status").textContent = "bad time: " + err.message;
  }
};
$("goto").addEventListener("keydown", e => { if (e.key === "Enter") $("gobtn").onclick(); });
$("clearbtn").onclick = () => {
  cursorT = null;
  $("goto").value = "";
  updateCursor();
  $("status").textContent = "cursor cleared";
};
$("viewwrap").addEventListener("click", e => {
  if (view === "source" || duration <= 0) return;
  const r = $("viewwrap").getBoundingClientRect();
  const frac = Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1);
  const t = frac * duration;
  setCursor(t);
  $("goto").value = fmtTime(t);
  $("status").textContent = "cursor @ " + fmtTime(t);
});
</script>
</body>
</html>
"""


# --- HTTP plumbing -------------------------------------------------------------

def page_html() -> str:
    """The embedded page with the server's colormap list injected."""
    opts = "".join(
        f'<option{" selected" if name == colormaps.DEFAULT else ""}>{name}</option>'
        for name in colormaps.available())
    return PAGE.replace("__CMAP_OPTIONS__", opts)


class Handler(BaseHTTPRequestHandler):
    server_version = "HarmorPhoneStudio/1.0"

    def _send(self, code: int, data: bytes, ctype: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _json(self, code: int, payload: dict) -> None:
        self._send(code, json.dumps(payload).encode("utf-8"), "application/json")

    def do_GET(self):  # noqa: N802 (stdlib naming)
        if self.path in ("/", "/index.html"):
            return self._send(200, page_html().encode("utf-8"),
                              "text/html; charset=utf-8")
        if self.path == "/health":
            return self._json(200, {"ok": True})
        return self._json(404, {"error": f"no route {self.path}"})

    def do_POST(self):  # noqa: N802
        routes = {"/render": render_request, "/relight": relight_request}
        handler = routes.get(self.path)
        if handler is None:
            return self._json(404, {"error": f"no route {self.path}"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(n).decode("utf-8")) if n > 0 else {}
            self._json(200, handler(body))
        except LookupError as e:               # /relight before any /render
            self._json(409, {"ok": False, "error": str(e)})
        except (ValueError, KeyError) as e:
            self._json(400, {"ok": False, "error": str(e)})
        except Exception as e:  # noqa: BLE001 - report, don't crash the server
            self._json(500, {"ok": False, "error": f"{type(e).__name__}: {e}"})

    def log_message(self, fmt, *args):
        print(f"  {self.command} {self.path} -> {args[1] if len(args) > 1 else ''}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        description="Phone Studio: camera-roll -> synth PoC server (Termux).")
    ap.add_argument("--host", default="127.0.0.1",
                    help="Bind host (default localhost; 0.0.0.0 for LAN)")
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args(argv)

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"phone studio on http://{args.host}:{args.port}  (open in the phone's browser)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nshutting down.")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
