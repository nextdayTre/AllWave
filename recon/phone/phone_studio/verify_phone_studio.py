#!/usr/bin/env python3
"""Verification of Phone Studio's request handlers (no browser needed).

Run: python verify_phone_studio.py
render_request() / relight_request() are pure dict-in/dict-out functions; the
HTTP handler and the embedded page are plumbing around them. Asserts:
  * /render round trip: ok, all four images (incl. waveform), sane metrics
  * display params (view_audio adoptions): gate only darkens, log/manual
    band renders, metrics identical regardless of display knobs
  * /relight: re-colors the cached render, sizes match, 409-path (LookupError)
    before any render, unknown display keys rejected
  * one real HTTP round trip through the Handler (GET / has colormaps
    injected; POST /render and /relight succeed)
"""

from __future__ import annotations

import base64
import io
import json
import threading
import urllib.request
from http.server import ThreadingHTTPServer

import numpy as np
from PIL import Image, ImageDraw

import phone_studio as ph


def _doc_b64(w: int = 500, h: int = 220) -> str:
    img = Image.new("L", (w, h), 255)
    d = ImageDraw.Draw(img)
    d.text((16, 14), "PHONE STUDIO PATH", fill=0)
    d.rectangle([16, 90, w - 16, 100], fill=0)
    for x in range(16, w - 16, 30):
        d.rectangle([x, 130, x + 14, 200], fill=0)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _img(b64: str) -> Image.Image:
    return Image.open(io.BytesIO(base64.b64decode(b64)))


def main():
    print("verifying phone studio request handlers:")
    src = _doc_b64()
    base = {"image_b64": src, "fft": 2048, "preview_s": 2.0,
            "params": {"rows": 220}}

    # /relight before any /render must be the 409 path
    ph._LAST = None
    try:
        ph.relight_request({"display": {}})
        raise AssertionError("relight before render should raise LookupError")
    except LookupError:
        pass
    print("  [ok] relight before render -> LookupError (HTTP 409)")

    # full render: waveform ships alongside the other views
    res = ph.render_request(dict(base))
    assert res["ok"] and res["previewed"]
    imgs = res["images"]
    for k in ("spectrogram", "waveform", "roundtrip", "encoded"):
        assert k in imgs, f"missing image {k}"
    spec, wave = _img(imgs["spectrogram"]), _img(imgs["waveform"])
    assert wave.size == spec.size, "waveform/spec size mismatch"
    print(f"  [ok] render: 4 views, waveform {wave.size} matches spec")

    # display params: gate only darkens; metrics identical to the open render
    gated = ph.render_request({**base, "display": {"gate_db": -20.0}})
    g_mean = np.asarray(_img(gated["images"]["spectrogram"])).mean()
    o_mean = np.asarray(spec).mean()
    assert g_mean <= o_mean + 1e-9, f"gate added light: {g_mean} vs {o_mean}"
    assert gated["metrics"] == res["metrics"], "display params changed metrics"
    print(f"  [ok] display: gate {g_mean:.1f} <= open {o_mean:.1f}, metrics untouched")

    # relight: cached re-color, manual band + log scale, size preserved
    rl = ph.relight_request({"fft": 2048, "display": {
        "freq_scale": "log", "auto_band": False,
        "f_view_min": 40.0, "f_view_max": 5000.0}})
    assert rl["ok"] and _img(rl["spectrogram"]).size == spec.size
    print(f"  [ok] relight: log/manual band re-color in {rl['elapsed_s']:.2f}s")

    # validation: unknown display key and bad colormap rejected
    for bad in ({"nope": 1}, {"colormap": "not-a-map"}):
        try:
            ph.build_display(bad)
            raise AssertionError(f"{bad} should be rejected")
        except ValueError:
            pass
    print("  [ok] validation: unknown display keys / colormaps rejected")

    # one real HTTP round trip through the Handler
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), ph.Handler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    try:
        url = f"http://127.0.0.1:{port}"
        page = urllib.request.urlopen(f"{url}/").read().decode("utf-8")
        assert "__CMAP_OPTIONS__" not in page, "colormap list not injected"
        assert "id=\"gate_db\"" in page and "id=\"blend\"" in page
        for path, body in (("/render", dict(base)),
                           ("/relight", {"display": {"gate_db": -30.0}})):
            req = urllib.request.Request(url + path,
                                         data=json.dumps(body).encode("utf-8"),
                                         method="POST")
            j = json.loads(urllib.request.urlopen(req).read())
            assert j["ok"], (path, j)
        print(f"  [ok] http: page serves with knobs, /render + /relight 200")
    finally:
        httpd.shutdown()
        httpd.server_close()

    print("all checks passed.")


if __name__ == "__main__":
    main()
