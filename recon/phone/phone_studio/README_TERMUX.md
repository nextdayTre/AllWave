# Phone Studio on Termux — setup

One-time setup to run the camera-roll → synth proof of concept locally on the
Galaxy A16.

## 1. Install Termux

Install **Termux from F-Droid** (https://f-droid.org/packages/com.termux/) or
the GitHub releases page. (The Play Store build is often outdated — F-Droid is
the safe choice.)

## 2. Install Python + the two DSP deps

Open Termux and run:

```sh
pkg update
pkg install python python-numpy python-pillow unzip
```

Use the `python-numpy` / `python-pillow` **pkg** packages, not `pip install` —
pip would try to compile them from source on the phone (slow, often fails).

## 3. Give Termux access to your files

```sh
termux-setup-storage
```

Grant the permission prompt. Your phone storage then appears at
`~/storage/shared` (Download folder = `~/storage/shared/Download`).

## 4. Unpack and run

Assuming `phone_studio.zip` is in your Download folder:

```sh
cd ~
unzip ~/storage/shared/Download/phone_studio.zip -d phone_studio
cd phone_studio
python phone_studio.py
```

You should see: `phone studio on http://127.0.0.1:8765`

## 5. Open the studio

Open **Chrome on the same phone** → `http://127.0.0.1:8765`

Tap **Pick image from camera roll…** → choose a photo → knobs re-render live.
The audio player under the spectrogram plays the render.

The view card carries the display extras (mirrored from the desktop studio's
view_audio adoptions): a **wave↔spec** blend slider (waveform layered under
the spectrogram) and a **go to** searchbar — type `SS` / `MM:SS` or tap the
plot to place a timestamp cursor. The **Display** knob section (colormap,
gate dB, linear/log axis, manual Hz view band) only re-colors the last
render via `/relight` — near-instant even on the phone, since nothing is
re-synthesized.

## Tips

- **Keep it alive:** Android kills background apps. Run `termux-wake-lock`
  before starting the server, and/or exclude Termux from battery optimization
  (Settings → Apps → Termux → Battery → Unrestricted).
- **Speed:** `preview sec` caps the rendered audio while you explore (same as
  the desktop studio). `upload width` caps how many pixels the photo
  contributes — width/pps = seconds of audio. Lower both if renders feel slow.
- **Stop the server:** Ctrl-C in Termux (Volume-Down + C works as Ctrl).
- **Update the code:** replace the files and re-run — no build step. (Later:
  `git clone` the repo in Termux and `git pull` instead of copying zips.)
