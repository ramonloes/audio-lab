<p align="center">
  <img src="docs/logo-stacked.svg" alt="audiolab" width="260">
</p>

<p align="center"><b>See what your synth is doing.</b><br>
A browser oscilloscope, spectrum analyzer and visual-art toy for an analog synth, built on a Bela board and a Raspberry Pi camera.</p>

---

## Summary

audiolab is a learning tool for analog synthesis. A **Moog Mavis** (or any line-level source, e.g. a Roland TD-08 drum module) plays into a **Bela** board, which streams the raw audio to a web page on your laptop. The page shows the signal in several ways and explains each one:

- **Scope views**: waveform, spectrum (with harmonics marked), envelope, spectrogram and a scrollable 10 s history, all on one shared cursor you can freeze and scrub.
- **Readouts**: frequency + note with a tuner, peak-to-peak, RMS, brightness (spectral centroid) and tempo.
- **Claude tutor**: a chat panel that sees the current readouts and a screenshot, answers questions about what you're hearing, and saves study notes.
- **Visual art**: generative *Branch* visuals that grow a tree per note, and a **Raspberry Pi camera** feed run through glitch filters driven by loudness, note onsets, brightness and pitch.
- **Clean-up and capture**: a mains-hum remover (Hum ✕), a learnable noise gate, fullscreen for the visuals, and **● Rec** to save the glitched video + the raw audio.

## How it works

<p align="center"><img src="docs/setup.svg" alt="Wiring: Mavis → Bela (3.5 mm audio) → laptop (USB); Raspberry Pi + camera → laptop (Wi-Fi)" width="900"></p>

```
Mavis ──3.5 mm──► Bela audio in L ──USB · WebSocket :5555──┐
Pi camera ──ribbon──► Raspberry Pi ──Wi-Fi · MJPEG :8888──► Node server (localhost:8090) ──► Browser
                                                            └─ /api/chat ──► Claude Code (claude -p)
```

- **The devices only capture and stream; all analysis runs in the browser.** The Bela (`bela/render.cpp`) sends 512-sample blocks at 44.1 kHz. The Pi runs `rpicam-vid` and the Node server relays its JPEG frames.
- **DSP in plain JavaScript** (`web/js/dsp/`): FFT, McLeod pitch detection, spectral-flux onsets → tempo, and a 200-notch hum filter.
- **No frameworks, no npm dependencies.** Plain ES modules and a single-file Node server that binds to `127.0.0.1` only.

## Quick peek

| Scope: waveform, spectrum, envelope, history | Spectrum + spectrogram |
|---|---|
| ![Scope views with readouts](docs/img/scope.png) | ![Spectrum and spectrogram](docs/img/spectrogram.png) |

<sub>Screenshots taken with a synthetic plucked sawtooth (A2–A3 notes with a filter envelope) instead of the Bela, so they're reproducible. Every view has an ⓘ card in the built-in guide:</sub>

<p align="center"><img src="docs/img/info.png" alt="Built-in guide page" width="640"></p>

## Getting started

**You need:** a [Bela](https://bela.io) board on USB, Node.js (tested on v25), and optionally [Claude Code](https://claude.com/claude-code) (for the tutor chat) and a Raspberry Pi with a camera module.

```bash
# 1. Build and start the audio streamer on the Bela (also syncs the Bela's clock)
scripts/deploy-bela.sh            # or: npm run bela
scripts/deploy-bela.sh run        # just start what's already on the board
scripts/deploy-bela.sh stop       # stop it

# 2. Start the local server
npm start
#   http://localhost:8090/            built-in guide
#   http://localhost:8090/scope.html  the scope
```

Plug the synth's headphone/line out into the Bela's **left** audio input. Keep the synth volume moderate; the Bela input is set to 0 dB gain.

### Camera (optional)

```bash
# Tell the server where the Pi is (this file is gitignored)
cp config.local.example.json config.local.json     # then set "piHost"

# On the Pi: stream MJPEG over TCP (restarts after each client disconnects)
while true; do rpicam-vid -t 0 -n --codec mjpeg --mode 1640:1232 --width 820 --height 616 \
  --framerate 30 -q 85 --listen -o tcp://0.0.0.0:8888; sleep 1; done
```

Then click **◉ Camera** in the scope. Setup and troubleshooting are in [Camera.md](Camera.md).

## Using it

| Control | What it does |
|---|---|
| `Space` / **Freeze** | Stop capture; click or drag in a history view to scrub, ← → to step |
| **Hum ✕** | Removes 60 Hz mains hum and its harmonics up to 12 kHz (notes are untouched) |
| **Gate** | Click while silent: learns the idle level so Visuals/Camera ignore noise |
| **✦ Visuals** / **◉ Camera** | Add the generative visuals / glitched camera panel |
| **⛶** | Fullscreen a visual panel (Esc to exit) |
| **● Rec** | Saves `…-video.mp4` (WebM in Firefox) + `…-audio.wav` (raw input), started together |
| **Chat** | Ask Claude about the sound; answers can be saved as study notes |

Convert a Firefox WebM recording to MP4:

```bash
ffmpeg -fflags +genpts -i in.webm -c:v libx264 -crf 18 -pix_fmt yuv420p -fps_mode cfr -r 30 -movflags +faststart out.mp4
```

## Project layout

| Path | What |
|---|---|
| `bela/render.cpp` | Bela streamer: input 0 → WebSocket |
| `server/server.js` | Static files, camera relay, `/api/chat` → `claude -p` |
| `web/js/` | App (`main.js`), stream + ring buffer (`source/`), DSP (`dsp/`), views, visuals, camera |
| `scripts/` | Bela deploy, Pi camera preview and stream tests ([scripts/README.md](scripts/README.md)) |
| `Basics.md` · `Oscilloscope.md` · `Camera.md` | Hardware notes, design log with measurements, camera setup |

## Status

Working: all scope views and readouts, tutor chat, Branch visuals, camera glitch panel, hum filter, noise gate, recording. Open: measure camera latency (to auto-align video and audio), find why the camera reaches ~18 fps instead of 30, and add a systemd service on the Pi.
