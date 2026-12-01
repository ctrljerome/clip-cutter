# Clip Cutter

Paste a link or drop a file. A light 360p copy is made for smooth playback.
Cut parts on the waveform, give each part a single or dual crop, and export one part, several parts, or all of them.

## Setup (once)
Install Node.js 20+, Python 3.12 and FFmpeg (all on PATH). Then:

    python -m venv .venv
    .venv\Scripts\python -m pip install -r requirements.txt     (Mac/Linux: .venv/bin/python)

Only yt-dlp is needed now. (Whisper and captions were removed.)

## Run
    npm start
Open http://localhost:5173

## Using it
- Drag on the waveform (or press I / O) to make a part. Drag a part's edges to trim.
- Click a part to select it. The Source view shows its crop boxes; the Result view shows exactly what will be exported.
- Single crop: one box fills the frame. Dual crop: two boxes, stacked in portrait or side by side in landscape. The Split slider sets the panel sizes.
- Switch Single/Dual per part (toolbar or the chip on the part card). "Apply to all parts" copies one crop to every part.
- Export tab: tick the parts you want, then One video (combined, in list order) or Separate videos. Each part card also has "Export this part".
- Type times: "Go to" jumps to a time (press G), "Add part" takes a range like 1:23-2:05, and part start/end boxes accept typed times. Formats: 83, 1:23, 1:02:03, 1h2m3s.
- Keys: I mark in, O mark out, G go to time, Space play/pause, arrows seek (Shift = 5s).

Link projects export each part from a full-quality download of just that part. Uploaded files export from the original.
Everything is stored in ./work/<id>/. Delete folders there to free space.
