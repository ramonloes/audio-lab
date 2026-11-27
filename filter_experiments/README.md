# Filter experiments

A standalone glitch photo editor in one file (`index.html`: plain HTML, CSS and JS, no dependencies, no build). Open it directly in a browser and drop a photo in. It's the place where filters are prototyped before some of them get ported to the scope's camera panel (`web/js/camera/filters.js`).

## What's in the page

### Filters tab
Four pixel filters. You can turn on any combination; they run in order, and **↑ Earlier / ↓ Later** changes that order.

| Filter | What it does | Reference image |
|---|---|---|
| **Data Glitch** | Streaks pulled left from an anchor column, color noise, displaced blocks, RGB split, LED/scanline grid, darken | `WhatsApp … 09.23.24.jpeg` |
| **Slice Shift** | Horizontal bands shifted sideways (sometimes vertically repeated) | `WhatsApp … 09.23.34.jpeg` |
| **Ghost Smear** | Blurred offset "double exposure" plus horizontal smear streaks | `WhatsApp … 09.23.45.jpeg` |
| **Chroma Melt** | Wavy diagonal warp (stair-stepped), horizontal smear, rainbow false color (hue cycles with brightness), grain | `colours.jpeg` |

Each filter has the signature `fn(img {width, height, data}, p {param: 0..1}, R) → Uint8ClampedArray`, where `R` is a seeded random generator (mulberry32). **Reshuffle** changes the seed, so the same settings give a new random layout. The `FILTERS` array drives the UI: each entry has its name, thumbnail and `[key, label, default]` sliders.

### Color tab
- **Tone:** Color / Gray (gray is applied after the filters).
- **Tint:** maps brightness to one color: shadows → dark tint, mid-tones → the tint itself, highlights → light tint. At strength 100 the photo becomes one color only.
- **RGB channels:** per-channel gain, 0–200 (100 = unchanged).

Tone and grade run on a cached copy of the filtered pixels (`state.filtered`), so moving these sliders doesn't re-run the filters.

### Story tab (Instagram 9:16)
- Output is 1080×1920. By default the **whole photo** fits the width and the empty space above and below is filled, instead of cropping the sides.
- **Framing:** Zoom (0 whole photo · 100 fills the frame · 200 = 2×) and a focus point (sliders, or click the photo).
- **Background fill:** Blur, Smear (edge rows stretched outward in jittered bands) or Mirror. Each has its own knobs: blur, gray, saturation, contrast, brightness, grain, and the photo's drop shadow. The background also has its own tint/RGB grade.
- The background is drawn on its own canvas, so its knobs never touch the photo.

### Other
- **Hold to see original** (top right) shows the unfiltered photo in the current format.
- **Download PNG:** the file name lists the active filters, e.g. `glitch+chroma-color-story.png`.
- Photos are scaled down to max 1600 px on the long side (`MAX_SIDE`), to keep it fast.

## Pipeline
```
photo → [filters, in order, seeded] → cache → gray? → color grade → work canvas
      → frame(): original size, or 1080×1920 story (background layer + photo) → visible canvas
```

## Ideas to expand
- **More filters:** pixel sorting, datamosh-style block repeats, dithering / halftone, posterize, VHS chroma bleed + tracking lines, JPEG-artifact crunch, scanline bending.
- **Duotone:** two colors (shadows/highlights) instead of a single tint; gradient maps.
- **Presets:** save/load the full state as JSON (or in `localStorage`), plus a few built-in looks.
- **Undo / reset all**, and a before/after split slider instead of "hold to see original".
- **More formats:** 4:5 feed post, 1:1, 16:9, plus text or a sticker-safe area guide for stories.
- **Full resolution export:** render at the original size on download (now capped at 1600 px).
- **Speed:** move filters to a Web Worker or WebGL. Chroma Melt takes ~110 ms at 1600×1000 on the main thread.
- **Animation:** export a short looping GIF/MP4 by animating the seed or the Chroma Melt phase.
- **Port to the scope's camera:** the color grade is cheap and would fit well (tint from pitch, strength from loudness; it also hides the NoIR purple cast). Chroma Melt fits too, but measure the camera fps first (~35 ms/frame at 820×616). See `../CLAUDE.md`.

## Notes
- Images (`.jpg`, `.jpeg`, `.png`) are git-ignored in this folder, so the 4 reference images used as filter thumbnails only exist locally. In a fresh clone the page still works, but the thumbnails will be blank.
- No server is needed: `file://` works, because the thumbnails are plain `<img>` tags, and photos are read from the file picker / drop.
- To check after editing: extract the `<script>` and run `node --check`; for the UI, a headless Chrome screenshot (`--screenshot`) works well.
