# Filter experiments

A glitch editor for **photos and videos**. You set the look in the browser with a live preview. Photos are exported by the page; videos are rendered at full resolution by a small local backend (Node + ffmpeg). It's also where filters are prototyped before some of them get ported to the scope's camera panel (`web/js/camera/filters.js`).

## Run
Needs Node and ffmpeg (`brew install ffmpeg`). No npm install.
```bash
cd filter_experiments
node server.mjs          # or: npm start
# open http://127.0.0.1:8091/
```
Double-clicking `index.html` no longer works, because browsers don't load JS modules from `file://`; the page says so if you try. The server only listens on `127.0.0.1`.

## Files
| File | What |
|---|---|
| `index.html` | The UI: tabs, knobs, preview, video playback bar, render progress. |
| `lib/fx.js` | **All the image processing**, shared by the page and the backend: filters, color grade, story framing, resampling. Pure pixel code (no canvas), so it runs the same in the browser and in Node. |
| `server.mjs` | Local backend: serves the page, receives uploads, runs renders. No dependencies. |
| `worker.mjs` | Render worker thread: runs `lib/fx.js` on one frame at a time. |
| `uploads/` | Videos sent by the page. Temporary: cleared every time the server starts. |
| `output/` | Rendered MP4s. |

## What's in the page

### Filters tab
Four pixel filters. You can turn on any combination; they run in order, and **↑ Earlier / ↓ Later** changes that order.

| Filter | What it does |
|---|---|
| **Data Glitch** | Streaks pulled left from an anchor column, color noise, displaced blocks, RGB split, LED/scanline grid, darken |
| **Slice Shift** | Horizontal bands shifted sideways (sometimes vertically repeated) |
| **Ghost Smear** | Blurred offset "double exposure" plus horizontal smear streaks |
| **Chroma Melt** | Wavy diagonal warp (stair-stepped), horizontal smear, rainbow false color (hue cycles with brightness), grain |

Each filter has the signature `fn(img {width, height, data}, p {param: 0..1}, R) → Uint8ClampedArray`, where `R` is a seeded random generator (mulberry32). **Reshuffle** changes the seed. `FILTERS` in `lib/fx.js` drives the UI: each entry has its name and `[key, label, default]` sliders (thumbnails are mapped in `index.html`).

**Glitch on video** (only shown for videos):
- **Steady** uses the same random layout on every frame, so the glitch stays put and the video moves underneath.
- **Live** uses a new layout every frame (seed + frame number). It's chaotic and flickery.

### Color tab
- **Tone:** Color / Gray (applied after the filters).
- **Tint:** maps brightness to one color: shadows → dark tint, mid-tones → the tint, highlights → light tint. At strength 100 the image becomes one color only.
- **RGB channels:** per-channel gain, 0–200 (100 = unchanged).

### Story tab (Instagram 9:16)
- Output is always **1080×1920** (Instagram's size), for photos and videos. By default the **whole** photo or video fits the width and the space above and below is filled, instead of cropping the sides.
- **Framing:** Zoom (0 whole · 100 fills the frame · 200 = 2×) and a focus point (sliders, or click the preview).
- **Background fill:** Blur, Smear (edge rows stretched outward in jittered bands) or Mirror, plus gray, saturation, contrast, brightness, grain and the photo's drop shadow. The background has its own tint/RGB grade (gray + tint = one-color background). Background knobs never touch the photo.

### Videos
- **Playback bar:** play/pause (or space), scrubber, mute, and **PNG** (saves the current frame at full resolution).
- The video uploads to the local server in the background as soon as you load it. **Render MP4** is enabled once that's done.
- **Render MP4** shows progress (frames, fps, time left) and has Cancel. When it's done, the file downloads and is also kept in `output/`.
- The preview runs at reduced size (960 px; story preview 540×960). Heavy filters can't keep up live: Chroma Melt previews at ~11 fps, Data Glitch at ~30 fps. That only affects the preview; the render keeps every frame.

### Photos
- Preview at max 1600 px. **Download PNG** renders at the photo's **full resolution** (or 1080×1920 for story).
- **Hold to see original** (top right) shows the source without filters or color, in the current format.

## How a video is rendered
```
uploads/<file> → ffmpeg: decode at original size + fps, rotation applied → raw RGBA frames
              → worker threads (up to 12; 6 for > 4 MP frames), each runs lib/fx.js renderFrame(frame, settings, frame number)
              → ffmpeg: H.264 (libx264, CRF 16, yuv420p) + original audio → output/<name>-<filters>[-story]-<time>.mp4
```
- **Same code as the preview**, so the render looks like what you saw (the filters scale with image size).
- **Resolution:** original size, or 1080×1920 for story. Odd sizes lose 1 px, because H.264 needs even sizes.
- **Frame rate:** the original's average frame rate, kept exact (e.g. 30000/1001 = 29.97). Variable-frame-rate phone clips become constant at that rate.
- **Audio:** copied untouched when it's AAC/MP3/ALAC, otherwise AAC 320 kbps.
- **Phone rotation:** portrait videos (stored landscape + a rotation flag) come out upright.
- **Speed** (measured on this Mac: 15 cores, 10 s 1080p clip, Data Glitch + Chroma Melt): original size took 13 s (300 frames, 22.7 fps); story took 8.4 s (35.6 fps). Lighter filters are faster; 4K is roughly 4× slower.

## Pipeline (lib/fx.js)
```
source → filterStage: scale to working size (never bigger than the source) → filters (seeded per frame)
       → finishStage: gray? → color grade → original size, or story: background layer (fill, blur, tone, grade, grain, shadow) + photo
```
The page caches `filterStage`, so color and story knobs don't re-run the filters.

## Ideas to expand
- **More filters:** pixel sorting, datamosh-style block repeats, dithering / halftone, posterize, VHS chroma bleed + tracking lines, JPEG-artifact crunch, scanline bending.
- **Video:** trim start/end, knobs that change over time (start → end values, keyframes), glitch on the beat or effects that follow the video's own sound (reuse the scope's `dsp/` analysis), a render queue.
- **Duotone:** two colors (shadows/highlights) instead of a single tint; gradient maps.
- **Presets:** save/load the full state as JSON (or in `localStorage`), plus a few built-in looks.
- **Undo / reset all**, and a before/after split slider instead of "hold to see original".
- **More formats:** 4:5 feed post, 1:1, 16:9, plus a sticker-safe area guide for stories.
- **Speed:** WebGL filters for a full-speed preview.
- **Port to the scope's camera:** the color grade is cheap and would fit well (tint from pitch, strength from loudness; it also hides the NoIR purple cast). Chroma Melt fits too, but measure the camera fps first. See `../CLAUDE.md`.

## Notes
- Images (`.jpg`, `.jpeg`, `.png`), videos, `uploads/` and `output/` are git-ignored in this folder and stay local. The filter cards point to local thumbnail images; without them the page still works, the thumbnails are just blank.
- **Testing:**
  - `node --check` on each JS file.
  - `lib/fx.js` can be run directly in Node on raw RGBA (`ffmpeg -i x.jpg -f rawvideo -pix_fmt rgba x.rgba`).
  - Backend: make test clips with `ffmpeg -f lavfi -i testsrc2=…` (add `-display_rotation 90` for a phone-style portrait clip) and POST them to `/api/upload` + `/api/render`.
  - UI: drive headless Chrome over the DevTools protocol in real time. `--virtual-time-budget` screenshots don't play video.
