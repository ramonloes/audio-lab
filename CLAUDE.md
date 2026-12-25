# Mavis Scope — agent handoff

A learning tool for analog synths: a **Moog Mavis** feeds a **Bela** board; a browser GUI shows the signal (scope, spectrum, readouts, etc.), explains it, has a Claude tutor chat, generative visuals, and a **Raspberry Pi camera** whose video is glitch-filtered by the audio.

Read next: `Basics.md` (hardware/connections), `Oscilloscope.md` (design log + findings), `Camera.md` (Pi camera setup + tests), `scripts/README.md`.

## Hardware / data flow
```
Mavis (headphone/VCA out) ─► Bela audio in L ─► bela/render.cpp ─WebSocket :5555─┐
Pi camera (NoIR v2) ─► rpicam-vid MJPEG TCP :8888 ─► server/server.js relay ─────┼─► browser (web/) does ALL analysis + rendering
                                                     server/server.js /api/chat ─┘   └─ chat ─► claude -p (user's subscription)
```
- Rule: **devices only capture/stream; all analysis lives in the browser**. Put logic on the Bela only if it must *act* in real time.
- Bela: `192.168.7.2` (standard USB address), `ssh root@192.168.7.2`, no password.
- Pi: address/user are private. They live in `config.local.json` (gitignored; template `config.local.example.json`) and the user's `~/.ssh/config` alias `campi`. Never write them into tracked files.
- The Node server binds `127.0.0.1` only.

## Run
```bash
scripts/deploy-bela.sh          # copy bela/ to board, build, run (also syncs Bela clock)
scripts/deploy-bela.sh run      # just run what's on the board · `stop` to stop
npm start                       # http://localhost:8090/ (info page) · /scope.html (GUI)
# On the Pi (user runs it; agent has no Pi SSH key unless ssh-copy-id was done):
while true; do rpicam-vid -t 0 -n --codec mjpeg --mode 1640:1232 --width 820 --height 616 --framerate 30 -q 85 --listen -o tcp://0.0.0.0:8888; sleep 1; done
```
After editing `server/server.js` restart the server. After editing `web/`, reload the page.

## Code map
| Path | What |
|---|---|
| `bela/render.cpp` | Streams input 0: `scope_data` binary `[uint32 seq][float32×512]`, `scope_control` JSON format msg. Uses `WSServer` (not `Gui`). Input gain set to 0 dB. |
| `server/server.js` | Static files, `/api/chat` (claude -p, JSON schema answer+note, notes → `notes/`), `/api/camera/*` relay (length-prefixed JPEG). No deps. |
| `web/js/main.js` | App: state, visibility, time model (live/frozen cursor, shared history axis), snapshot analysis, readouts, tuner, screenshot, loop. |
| `web/js/source/` | `bela.js` WS client · `ringbuffer.js` (10 s, absolute sample index) · `timeline.js` (envelope 10 ms blocks, spectrogram columns hop 512, spectral flux). |
| `web/js/dsp/` | `fft.js` · `analysis.js` (McLeod pitch, note, levels, centroid, peaks) · `tempo.js` (flux onsets → autocorrelation BPM) · `hum.js` (Hum ✕: 200 notches at 60·k Hz up to 12 kHz, applied before the ring buffer). |
| `web/js/views/` | Canvas views. `common.js` has shared margins + time-axis interactions. |
| `web/js/visuals/branch.js` | Branch visuals (from the user's `visual_art_test/docs/pluck-scope.html`) + "Follow signal" spawning. |
| `web/js/camera/` | `filters.js` (ported unchanged from the filters now in `filter_experiments/lib/fx.js`) · `view.js` (stream decode, audio→filter mapping, controls) · `recorder.js` (● Rec: canvas → MP4/WebM + raw WAV). |
| `web/index.html` | Info page: one card per view/readout (anchors used by ⓘ buttons). |
| `filter_experiments/` | Separate glitch photo/video editor where filters are prototyped (`node server.mjs` → :8091; see its README). Processing is in `lib/fx.js` (shared by the page and a Node + ffmpeg video renderer). Has Chroma Melt, color grade (tint + RGB) and Instagram Story 9:16 framing, which are **not** ported to the camera yet. |
| `scripts/` | `deploy-bela.sh`, `pi-preview.mjs` (standalone camera preview), `test-pi-stream.mjs` (fps/bandwidth test). |

## Conventions
- Plain ES modules, no frameworks, no npm deps. Dark theme tokens in `web/css/theme.css`.
- Adding a panel: markup in `scope.html` (`panel-<id>`), add `<id>` to `DEFAULT_VISIBLE` and `SCOPE_VIEWS` in `main.js`, a toggle button, draw it in `loop()`, and add an info card in `index.html`.
- Settings persist in `localStorage['scope.settings']`. Bump `PARAMS_VERSION` in `branch.js` when visuals defaults change.
- Record decisions, measurements and findings in `Oscilloscope.md` / `Camera.md` (short, factual, with numbers).

## Testing without hardware
- `node --check` every edited JS file.
- DSP/visuals: run modules in Node with synthetic signals (stub canvas/DOM for `branch.js`).
- GUI: headless Chrome screenshot of a **temporary** `web/_selftest.html` (a copy of `scope.html` that pushes synthetic samples into `app.ring`/`app.timeline`), served by the running server. **Delete it after.** The user explicitly does not want a demo source in the app. Headless Chrome throttles rAF, so fps/onset counts there are meaningless.
- Camera: fake Pi = tiny TCP server replaying a JPEG; run a second server with `PORT=8095 PI_HOST=127.0.0.1 PI_PORT=<port>`.

## Gotchas
- Bela has no RTC (boots in 2016). `deploy-bela.sh` syncs the clock, otherwise make may skip rebuilding edited files.
- `rpicam-vid --listen` serves ONE client, then exits. Only one consumer at a time (Camera panel *or* `pi-preview.mjs`).
- The camera relay never writes to the Pi, so a dead Pi connection looked alive ("streaming", 0 fps). Fixed with a 3 s no-data watchdog in `server.js` that reconnects.
- Camera is **NoIR**: purple/pink cast is expected (Gray mode hides it).
- Firefox's MediaRecorder only does WebM; Chrome gives MP4. Convert: `ffmpeg -fflags +genpts -i in.webm -c:v libx264 -crf 18 -pix_fmt yuv420p -fps_mode cfr -r 30 -movflags +faststart out.mp4` (WebM from MediaRecorder has no duration and variable frame rate).
- Bela `WSServer` calls the receive callback unconditionally: every address needs one.
- `claude -p` flags verified on Claude Code 2.1.x: `--output-format json --tools Read --restricted --strict-mcp-config --permission-prompts none --json-schema … --resume <id>`. About 9 s per reply with a screenshot.

## Privacy / publishing (repo is pushed to a private GitHub repo)
- Before any push: scan for secrets, private IPs (other than 192.168.7.2 / localhost), usernames, emails, home paths, with `git grep --untracked`, and check the history.
- Ignored and private: `config.local.json`, `notes/`, `.chat/`.
- Commits use the user's GitHub noreply email (set repo-locally). Only commit/push when the user asks.

## Working with this user
- Learning-focused: explain the science briefly, with measurements. Keep docs concise.
- For bigger features: discuss options first, then build. Verify with tests/screenshots and report numbers.
- Wants dark UI, panels that add to (never replace) the existing views, and "hide controls" toggles on control-heavy panels.

## Status / next steps (as of 2026-11-27)
- Done: scope views, readouts (tuner, tempo), info page, chat + study notes, Branch visuals, Camera panel with signal-driven glitch filters, Bela clock sync, camera relay watchdog, ● Rec (video + WAV), ⛶ fullscreen (Camera/Visuals), Hum ✕ filter, Gate (noise gate for Visuals/Camera).
- Inputs used so far: Moog Mavis and a **Roland TD-08** drum module (3.5 mm out → Bela in L). The idle TD-08 leaves ~−26 dBFS of drifting tones after Hum ✕; that's what Gate is for.
- Camera used live with the real Pi on 2026-11-24: a 7.6 min recording at 820×616 averaged only ~18.5 unique fps (30 requested). Cause not investigated (Pi, relay or browser processing).
- Open items: find the camera fps bottleneck; measure stream bandwidth at `-q 85`; measure camera latency (film a stopwatch) so Rec video/audio offset is known; systemd service on the Pi instead of the shell loop; optional GPU/WebGL filters for higher resolution; brightness normalized by pitch (so pitch doesn't move "height" in visuals); user hasn't decided whether to remove Fade Burst/Multiplier from visuals; repo has no README/LICENSE yet.
- Check `git status` for uncommitted work before starting.
