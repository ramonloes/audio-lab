# Oscilloscope

Working log for the custom signal visualizer. See [Basics.md](Basics.md) for the setup.

## Goal
An interactive, dark-mode web GUI that shows the Mavis signal (captured by Bela) in several views: waveform, spectrum, history and more. Includes an info page and a Claude chat panel for learning.

## Input
- Source: Bela audio input (Mavis headphone/VCA out).
- Sample rate: 44.1 kHz (Bela default).

## Architecture
Options (chose **C**):
- **A. Bela built-in scope**: no code, but not customizable.
- **B. Bela GUI (served by Bela)**: custom HTML/JS hosted on the board at `bela.local/gui`.
- **C. Standalone web app**: a small `render.cpp` on Bela streams raw samples over WebSocket. A separate HTML/CSS/JS project on the laptop does all analysis and rendering.

Some code must run on Bela to get samples off the board, but it can be minimal.

Bandwidth: 44.1 kHz × float32 × 1 ch ≈ 176 KB/s, which is easy over USB networking.
5 s buffer = 220,500 samples ≈ 880 KB, which is trivial for a browser.

## Candidate views
| View | Shows | Synth part it reveals |
|---|---|---|
| Waveform (triggered) | Stable single-cycle shape | VCO shape, filter effect on shape |
| History (5 s, zoom/pan) | Signal over time | Note on/off, modulation |
| Envelope (peak/RMS) | Loudness over time | VCA + EG (ADSR) |
| Spectrum (FFT, dB, log freq) | Harmonic content | VCO shape, VCF cutoff/resonance |
| Spectrogram | Spectrum over time | Filter sweeps, LFO |
| Pitch track | Frequency over time | Pitch, vibrato, glide |
| Readouts | Freq + note, Vpp, RMS, DC, centroid | Quick numbers |
| XY / Lissajous | Ch L vs Ch R | Needs 2 inputs |

## Decisions
- Architecture: **option C** (Bela streams raw samples, laptop web app does everything else).
- Mono input (Mavis is mono).
- Dark mode GUI.
- Chat via Claude Code headless (`claude -p`), no API key.
- Spectrum uses a short FFT window, not the whole 5 s. Default 4096 samples, selectable.
- The evolution over time lives in the **spectrogram**, which covers the 5 s buffer.
- When frozen, the spectrum shows the window at the cursor position in the history.

## GUI model
Two kinds of view:

| Snapshot views ("now", short window) | History views (whole buffer) |
|---|---|
| Waveform (triggered) | History waveform |
| Spectrum | Envelope |
| Readouts | Spectrogram |

Rules:
- **One cursor.** Snapshot views always show the window at the cursor.
- **Live**: the cursor is pinned to "now", and snapshots update continuously.
- **Frozen**: capture stops, and dragging the cursor in any history view scrubs every snapshot view.
- **History views share one time axis.** Zooming or panning one does the same to all of them.

Settings (kept few):
- Snapshot window: 1024 / 2048 / **4096** / 8192 samples. Applies to spectrum and readouts. The waveform view has its own zoom.
- History length: 2 / **5** / 10 s.
- Show/hide toggle for each view.

Defaults:
- **On**: Waveform (snapshot, the main view), Spectrum, Readouts, and a thin History strip for scrubbing.
- **Off**: Envelope, Spectrogram. Turn them on when needed.
- The History waveform can be expanded from the thin strip to full size, and zoomed down to individual cycles.

## View specs
| View | Type | X axis | Y axis | Interaction | Default |
|---|---|---|---|---|---|
| Waveform | Snapshot | Time (ms), a few cycles | Amplitude (−1…1) | H/V zoom, trigger level (rising edge) | On |
| Spectrum | Snapshot | Frequency (Hz, log, 20 Hz–20 kHz) | Magnitude (dBFS) | Hover to read Hz/dB, peak markers | On |
| Readouts | Snapshot | Numbers only | Numbers only | None | On |
| History | History | Time (s, −5…0) | Amplitude (min/max per pixel) | Drag cursor (frozen), zoom/pan, expand | On (thin strip) |
| Envelope | History | Time (s) | Level (peak + RMS, dB) | Shared zoom/pan/cursor | Off |
| Spectrogram | History | Time (s) | Frequency (Hz, log) with color = dB | Shared zoom/pan/cursor | Off |

Readouts: Frequency (Hz), Note + cents, Peak-to-peak, RMS (dBFS), Brightness (spectral centroid, Hz).

Amplitude is normalized (full scale = ±1), not volts, because the Bela audio input isn't calibrated.

## FFT window trade-off (fs = 44.1 kHz)
| N | Window length | Bin width |
|---|---|---|
| 1024 | 23 ms | 43 Hz |
| 2048 | 46 ms | 21.5 Hz |
| 4096 | 93 ms | 10.8 Hz |
| 8192 | 186 ms | 5.4 Hz |

Bigger N gives finer frequency detail but blurs fast changes. Low notes need bigger N to separate their harmonics.

## Extra features (proposed)
### Info page
- A landing page with one section per view and readout covering: what it is, how to read it, and which synth part it reveals.
- Each panel in the scope gets an **ⓘ** button that links to its section.

### Claude chat panel
- A chat box inside the GUI.
- **Backend: Claude Code in headless mode (`claude -p`)**, run by a small local server. It uses the existing Claude subscription login: no API key and no extra bill, but it counts toward the plan's usage limits.
  - `--output-format json` returns the answer and a `session_id`. `--resume <id>` keeps the conversation going.
  - Tools restricted: only reading the screenshot file. No shell, no file edits.
  - A few seconds of startup per message, which is fine for a chat.
- The local server listens on `localhost` only, and also serves the web app files.
- Context: each message can attach the current readouts, spectrum peaks and settings, and optionally a screenshot of the views (saved to a temp file for Claude to read).
- Rejected: the Claude API (separate billing), and storing the API key on AWS (no gain over local storage).

### Study notes from chats
- After each Q&A, Claude extracts a compact note, not the full transcript:
  - Question (one line)
  - Answer (2–4 bullet points)
  - Key concepts / tags
  - Signal context at that moment (readouts and settings)
- Stored locally as Markdown, one file per day in `notes/`, ready to study later. Optional sync to S3 later.

Updated architecture: `Bela (render.cpp) ──WebSocket──► Browser ◄──HTTP──► Local server ──► claude -p (Claude Code)`

## Technical design
> **Original plan (2026-11-18).** Where it differs from the code, the code and the later sections (Status, Findings) are right. Differences: there is no Demo source (removed by request), Bela uses `WSServer` (not `Gui`), pitch is McLeod/NSDF (not YIN), the spectrogram hop is 512, there is no `state.js`, and the chat/notes go through `/api/chat` only. For the current file map see `CLAUDE.md`.

### Components
```
┌────────── Bela ──────────┐   WebSocket    ┌──────── Browser ────────┐   HTTP    ┌── Local server (Node) ──┐
│ render.cpp               │  float32 blocks │ ring buffer + DSP + UI  │ ◄───────► │ static files            │
│ audio in → ring → sender │ ──────────────► │ (all analysis here)     │           │ /api/chat → claude -p   │
└──────────────────────────┘                 └─────────────────────────┘           │ /api/notes → notes/*.md │
                                                                                   └─────────────────────────┘
```

### Bela side (`bela/render.cpp`)
- `render()` copies input channel 0 into a lock-free ring buffer. No networking here (real-time thread).
- An auxiliary (non-RT) task sends blocks of **512 samples** (~11.6 ms, ~86 msgs/s, 2 KB each) as binary float32.
- Transport: Bela's built-in `Gui` library WebSocket (port 5555, `gui_data`). _Verify the message framing on the board._ Fallback: our own `WSServer` endpoint.
- The browser connects straight to `ws://bela.local:5555/...`. If that's blocked, the Node server proxies it.

### Browser side
**Data**
- Ring buffer: `Float32Array(44100 × 10)` (sized for the 10 s max). Tracks the write index and the total sample count, which serves as the time base.
- Sources: **Bela** (WebSocket) or **Demo** (a synthetic saw/square/sine with filter sweep and envelope), so development and testing work without the board.

**State** (one object, all views read from it)
- `mode`: live | frozen. `cursor`: sample index. `historyZoom`/`historyPan`: shared time axis.
- `fftSize`, `historyLength`, `visible{view: bool}`, `trigger{level}`, `waveZoom{x, y}`.

**DSP** (plain JS, no libraries)
| Feature | Method |
|---|---|
| FFT | Radix-2 iterative, Hann window, magnitude in dBFS |
| Pitch | Autocorrelation (YIN-style) on the snapshot window |
| Note + cents | `midi = 69 + 12·log2(f/440)` |
| RMS / peak-to-peak | Over the snapshot window |
| Brightness | Spectral centroid `Σ f·|X| / Σ |X|` |
| Envelope | Peak + RMS per 10 ms block, stored in the buffer timeline |
| Spectrogram | FFT columns every 1024 samples (hop), stored as a ring of columns |
| Trigger | Rising-edge crossing of the trigger level, with hysteresis |

**Rendering**
- Canvas 2D, one canvas per view, `requestAnimationFrame` (60 fps), HiDPI-aware.
- History: min/max decimation per pixel column, switching to raw samples when zoomed in.
- Interaction: wheel zooms, drag pans, click/drag on a history view moves the cursor (frozen mode).

### Local server (`server/server.js`)
- Node, no dependencies (`node:http`, `node:child_process`), bound to `127.0.0.1`.
- `GET /*`: serves `web/`.
- `POST /api/chat {message, context, screenshot?, sessionId?}`:
  - Writes the screenshot to a temp PNG.
  - Runs `claude -p` with `--output-format json`, `--resume <sessionId>`, read-only tools, and an appended system prompt (synth tutor; reply with JSON `{answer, note}`).
  - Appends `note` to `notes/YYYY-MM-DD.md` and returns `{answer, sessionId}`.
- _Verify the exact CLI flags at implementation._

### UI
```
┌ [● Live/❚❚ Freeze] [Window 4096▾] [History 5s▾] [Wave][Spec][Env][Sgram] [Demo|Bela] [ⓘ Info] [💬] ┐
│ ┌ Waveform ─────────────────────────────┐ ┌ Readouts ──┐ ┌ Chat ──────────┐          │
│ │                                       │ │ 110.0 Hz   │ │                │          │
│ └───────────────────────────────────────┘ │ A2  +3¢    │ │                │          │
│ ┌ Spectrum ─────────────────────────────┐ │ Vpp 1.42   │ │                │          │
│ │                                       │ │ RMS −12 dB │ │ [ask…]   [📷]  │          │
│ └───────────────────────────────────────┘ │ Bright 820 │ └────────────────┘          │
│ (Envelope / Spectrogram when toggled on)  └────────────┘   (collapsible)            │
│ ┌ History ───────────────────|─────────────────────────────────────────────┐         │
└─────────────────────────────────────────────────────────────────────────────────────┘
```
- Pages: `index.html` (info/landing) and `scope.html` (the GUI). Each panel has an ⓘ button linking to its info section.

### Dark theme
| Token | Value | Use |
|---|---|---|
| `--bg` | `#0d0f13` | Page |
| `--panel` | `#151920` | Panels |
| `--grid` | `#252b34` | Grid lines |
| `--text` | `#d7dde5` | Text |
| `--muted` | `#7b8592` | Labels, axes |
| `--trace` | `#5eead4` | Main waveform |
| `--accent` | `#f59e0b` | Cursor, trigger, peaks |
- Spectrogram colormap: dark → purple → orange → yellow (inferno-like).

### File structure
```
bela/render.cpp
server/server.js
web/
  index.html            info page
  scope.html            GUI
  css/theme.css
  js/main.js            wiring + render loop
  js/state.js
  js/source/ringbuffer.js, bela.js, demo.js
  js/dsp/fft.js, analysis.js
  js/views/waveform.js, spectrum.js, readouts.js, history.js, envelope.js, spectrogram.js
  js/chat.js
notes/                  study notes (generated)
```

### Build phases
1. GUI skeleton, dark theme, Demo source, ring buffer, Waveform, History, Live/Freeze/cursor.
2. Spectrum, Readouts, Envelope, Spectrogram.
3. Bela `render.cpp` and streaming. Test with the Mavis.
4. Info page and ⓘ links.
5. Local server, chat panel, study notes.

## Status
v0.1 implemented: all views, readouts, info page, Claude chat with study notes. Tested with a synthetic signal and a live Bela connection. Not yet tested with the Mavis playing.

### Run
```bash
scripts/deploy-bela.sh     # build + run the streamer on Bela (stop: scripts/deploy-bela.sh stop)
npm start                  # local server -> http://localhost:8090/ (info) and /scope.html (GUI)
```
Env overrides: `PORT`, `SCOPE_MODEL` (default `sonnet`), `SCOPE_EFFORT` (default `low`), `CLAUDE_BIN`.

### Stream protocol (implemented)
- `ws://192.168.7.2:5555/scope_control`: text. On connect it sends `{"event":"connection","sampleRate":44100,"blockSize":512}`.
- `ws://192.168.7.2:5555/scope_data`: binary frames `[uint32 seq][float32 × 512]`, little-endian, ~86 frames/s.
- Uses Bela's `WSServer` library directly (not `Gui`, which sends every buffer as 2 frames). `sendRt()` is RT-safe: it queues to a non-RT thread.

### Chat command (implemented)
`claude -p <prompt> --output-format json --model sonnet --effort low --tools Read --restricted --strict-mcp-config --permission-prompts none --append-system-prompt <tutor> --json-schema <answer+note> [--resume <id>]`
- Runs in `.chat/` (the screenshot is written there, then deleted after the reply).
- Returns `structured_output.{answer, note}` and `session_id`.

## Tuner + Tempo (readouts)
- Both computed in the browser. Bela only streams. Logic moves to `render.cpp` only if the Bela must *act* on it in real time (e.g. output a clock synced to the tempo).
- **Tuner**: needle = unrounded cents from the nearest note (±50), green within ±5¢, plus the distance in Hz and the target frequency. Light smoothing while on the same note.
- **Tempo**: spectral flux per spectrogram column (hop 512 = 11.6 ms) → onset peaks (above mean + 1.5σ and an absolute floor of 1800) → autocorrelation of the onset train over 8 s, 50–220 BPM, mild prior around 115 BPM, parabolic interpolation. Refreshed every 0.5 s.
- Flux measured: onsets 2.6k (legato) to 20k (plucks); drone noise ≤ 1.3k; silence ≤ 0.6k.
- Tests: plucks 70/90/120 BPM read within 0.2 BPM; 140 BPM with ±15 ms human timing read 139.6; legato at 100 read 99.8; drone, filter sweep, random notes and silence read “—”.

## Visuals (Branch)
- **✦ Visuals** in the top bar adds a Visuals panel above the other views; it doesn't hide them.
- Migrated from `visual_art_test/docs/pluck-scope.html`: the Branch pattern only (seeded root/lightning trees + "Web" tendrils between nearby notes), plus the note engine that drives it.
- Params: Sensitivity, Max Trees (was "Max Cells"), Fade, Chaos, Multiplier, Fade Burst, Web, plus the Follow signal group (Growth, Pitch trigger, Timbre trigger, Height ← brightness, Size ← brightness). Saved in localStorage.
- Input: the Bela stream instead of the mic. Onsets come from an RMS rise over an adaptive noise floor; pitch from our McLeod detector (the original used O(n²) autocorrelation).
- Pitch→x range widened from E1–G4 (bass) to C1–C6 (Mavis).
- Finding: a held Mavis note gave only 4 amplitude onsets in 8 s (live RMS 0.27–0.34), and Fade Burst culled ~6.7 trees/s, so the screen stayed nearly empty.
- Fix: "Follow signal" spawning. Growth = sprouts/s while sounding; Pitch trigger = new tree on a pitch move of N semitones; Timbre trigger = new tree on a brightness change of N%; Size ← brightness scales the trees. Defaults changed to Max Trees 40 and Fade Burst 0.
- Simulated over 10 s: held note 1 → 22 trees; legato melody 35; plucks 39; silence 0.
- Cutoff reacted much less than pitch, because the timbre reference was reset by every growth sprout (~0.5 s), so slow sweeps never crossed 25%. Fix: the reference only updates on onset/timbre trees, the threshold dropped to 15% (log ratio), and a new **Height ← brightness** param maps brightness 250 Hz–4 kHz to bottom→top. Cutoff wobble: timbre trees 3 → 20 per 10 s; a fixed cutoff gives 0.
- Left out on purpose: kaleidoscope, feedback warp, particles, birth/death rings, the other patterns, demo riff.
- Code: `web/js/visuals/branch.js`.

## Camera (Raspberry Pi)
- Implemented as the **◉ Camera** panel (relay in `server/server.js`, code in `web/js/camera/`). Verified with a fake Pi stream, then used live with the real Pi on 2026-11-24 (see Camera.md).
- Setup, verification commands and the audio→filter mapping: [Camera.md](Camera.md).
- Plan: the Pi only captures (`rpicam-vid` MJPEG over TCP). The Node server splits JPEG frames and relays them (same origin, so canvas filters can read pixels). Filters run in the browser and are driven by the audio features. Filters come from `img_edit_visuals` (Data Glitch, Slice Shift, Ghost Smear).
- Test 2026-11-20: `rpicam-vid -t 0 -n --codec mjpeg --width 640 --height 480 --framerate 30 --listen -o tcp://0.0.0.0:8888`
  - 30.1 fps steady, frame gap median 33 ms / p95 36 ms / max 42 ms, ~10 KB/frame, 0.26 MB/s, first frame after 0.9 s.
  - `--listen` serves one client and then exits, so production needs a restart loop or a systemd service on the Pi.
  - End-to-end latency not measured yet (point the camera at a stopwatch).

## Findings
- Bela's default audio input gain is **+10 dB** (`-I` option). Our project sets **0 dB** so a headphone-level signal doesn't clip.
- `Gui::sendBuffer` sends two frames per buffer (header `"id/type"` + data), so we use `WSServer` with one binary frame instead.
- `WSServer` calls the receive callback unconditionally, so every address needs one (a no-op is fine).
- Stream verified: 86 frames/s, 0 dropped, 2052 bytes/frame.
- Pitch (McLeod/NSDF via FFT autocorrelation, 4096 window): accurate from 32 Hz to 2 kHz on synthetic saw/square/sine.
- `claude -p` round trip with screenshot is about 9 s. `--resume` keeps context across messages.
- The input is also passed through to the Bela audio out (`kPassthrough` in `render.cpp`).

## Open questions
- Trigger with heavy resonance or noise: is the 5% hysteresis enough?
- Mavis headphone out level vs Bela input at 0 dB gain: check headroom with the volume at max.

## Hum filter (2026-11-24)
- Problem: mains hum at 60 Hz + harmonics, 180 Hz the loudest. The source can't be fixed in this setup (cause not verified; likely a ground loop).
- v1 `web/js/dsp/hum.js`: 20 RBJ biquad notches at 60·k Hz (k = 1..20), constant 2 Hz bandwidth (Q = f/2), float64. Applied in the browser before the ring buffer; the Bela still streams raw. Toggle **Hum ✕** in the top bar (persisted, off by default). Rec saves raw audio.
- Node test, 44.1 kHz sine, steady state: hum lines 60…1200 Hz −123 dB; 59.95 Hz (mains drift) −26 dB; 61.7 Hz −1.3 dB; 65.4 −0.2; 116.5 −0.3; 185 −0.2; 110/220/440/880/1260 0.0 dB. CPU: 1.8 ms per second of audio.
- Settling: ~2 Hz notch → ~0.16 s time constant, so the hum fades out over ~0.5 s after switching on.
- Real capture (6 s raw from the Bela, nothing played, 0.34 Hz bins): every peak is an exact 60·k Hz line (180 Hz −18.7 dB loudest, 60 Hz −19.5). Lines stay ~15 dB above the floor up to 12 kHz (buzzy hum), so the 1.2 kHz limit left 1260, 1320 … audible. Raw RMS −14.5 dBFS.
- v2: notches up to 12 kHz (200 stages), width max(2 Hz, 0.1 %·f) to cover mains drift (±0.02 Hz × k). On the capture: lines −30 dB up to 12 kHz, RMS −14.5 → −26.2 dBFS. CPU 25 ms per second of audio. Tones: 110–4186 Hz ≤ −0.1 dB; 6003 Hz −2.5 dB (3 Hz from a line).
- Residual after filtering is not 60·k: pairs near 490/497, 610/616, 730/736, 850/857 Hz (120 Hz spacing, offset ~+10/+16 Hz), drifting a few Hz between captures. It's the idle **Roland TD-08** output (the instrument connected then), not mains. It drifts, so notches can't remove it → noise gate below.

## Noise gate (2026-11-24)
- Top-bar **Gate**: click while idle → 1 s of the (hum-filtered) signal, 95th percentile of 23 ms RMS blocks + 4 dB. Persisted (`gateDb`). Used by Visuals (no onsets/sprouts below it) and Camera (loudness mapped gate…−6 dBFS, onsets ignored below it). Scope views and Rec unaffected.
- Real TD-08 idle captures: learned −20.9 / −21.3 dB; 0 of 215 idle 23 ms blocks pass the gate.
