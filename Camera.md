# Camera (Raspberry Pi)

How the Pi camera was found, verified and streamed. Real addresses and usernames are kept out of the repo. Commands use the SSH alias `campi`, or the placeholders `<PI_USER>` / `<PI_HOST>`.

## Hardware
- Raspberry Pi on the local network (WiFi), running Debian 13 (trixie).
- Camera Module v2 **NoIR**: Sony IMX219, 3280×2464, ribbon cable (CSI). No infrared filter, so colors look pink/purple under normal light, and it can see IR light (works in the dark with an IR lamp).

## 0. One-time local setup (not in the repo)
Put the real values in `~/.ssh/config` on the Mac, so the repo only ever says `campi`:
```
Host campi
  HostName <PI_HOST>
  User <PI_USER>
```
Optional: install the Mac's SSH key on the Pi for passwordless login.
```bash
ssh-copy-id campi
```

## 1. Find the Pi on the network (from the Mac)
```bash
cut -d' ' -f1 ~/.ssh/known_hosts | sort -u      # hosts this Mac has SSH'd into before
ping -c1 raspberrypi.local                       # default mDNS name (didn't answer here; the hostname was changed)
nc -z -G 3 <PI_HOST> 22                          # is the SSH port open?
ssh -o BatchMode=yes <PI_HOST> true              # key login? ("Permission denied" = needs password or ssh-copy-id)
```

## 2. Check the OS (on the Pi)
```bash
ssh campi
grep VERSION= /etc/os-release                    # -> VERSION="13 (trixie)"
```
Bookworm and newer use `rpicam-*`. Bullseye uses `libcamera-*`. Very old systems use `raspistill`.

## 3. Detect the camera (on the Pi)
```bash
rpicam-hello --list-cameras
```
Result:
```
0 : imx219 [3280x2464 10-bit RGGB]
    Modes: 640x480   [206.65 fps - (1000, 752)/1280x960 crop]   <- center crop, narrow view
           1640x1232 [41.85 fps  - (0, 0)/3280x2464 crop]       <- full field of view
           1920x1080 [47.57 fps  - (680, 692)/1920x1080 crop]   <- cropped
           3280x2464 [21.19 fps  - full sensor]
```
"No cameras available!" would mean it's not detected: reseat the ribbon with the Pi powered off, and check that `camera_auto_detect=1` is in `/boot/firmware/config.txt`.

## 4. Test photo
```bash
rpicam-still -n -o test.jpg                                   # on the Pi
scp campi:~/test.jpg ~/Desktop/pi-test.jpg && open ~/Desktop/pi-test.jpg   # on the Mac
```
Result: photo OK.

## 5. Test video streaming
On the Pi, stream MJPEG over TCP (it waits for one client, then exits when that client disconnects):
```bash
rpicam-vid -t 0 -n --codec mjpeg --width 640 --height 480 --framerate 30 --listen -o tcp://0.0.0.0:8888
```
| Flag | Meaning |
|---|---|
| `-t 0` | run forever |
| `-n` | no preview window |
| `--codec mjpeg` | one JPEG per frame (easy to split and show in a browser) |
| `--listen -o tcp://0.0.0.0:8888` | act as a TCP server on port 8888 |

On the Mac, measure it for 8 s and save one frame:
```bash
node scripts/test-pi-stream.mjs <PI_HOST> 8888 8 /tmp
open /tmp/pi-frame.jpg
```

Result (2026-11-20, WiFi, 640×480):
| Measure | Value |
|---|---|
| Frame rate | 30.1 fps |
| Gap between frames | median 33 ms, p95 36 ms, max 42 ms |
| Frame size | ~10 KB |
| Bandwidth | 0.26 MB/s |
| First frame | 0.9 s (camera start-up) |

## 6. Live preview in the browser
On the Pi, keep the camera serving with the full field of view (scaled down). The loop restarts it after each client disconnects:
```bash
while true; do rpicam-vid -t 0 -n --codec mjpeg --mode 1640:1232 --width 820 --height 616 --framerate 30 --listen -o tcp://0.0.0.0:8888; sleep 1; done
```
On the Mac, relay it to a local page:
```bash
node scripts/pi-preview.mjs <PI_HOST>      # then open http://localhost:8091
```
`pi-preview.mjs` splits the JPEG frames and re-serves them as an HTTP multipart stream, with a status line (connected · fps · frames). It reconnects automatically. Result: live video working (2026-11-20).

## 7. Camera view in the scope
- The scope server relays the Pi stream (`/api/camera/stream`, length-prefixed JPEG frames). It connects when the Camera panel opens and disconnects 5 s after it closes. The Pi serves only one client, so close `pi-preview.mjs` first.
- The Pi address lives in `config.local.json` (gitignored), copied from `config.local.example.json`:
  ```json
  { "piHost": "<PI_HOST>", "piPort": 8888 }
  ```
  `PI_HOST` / `PI_PORT` environment variables override it.
- In the GUI, **◉ Camera** adds the panel. Frames are decoded and resized in the browser (`createImageBitmap`), filtered (`web/js/camera/filters.js`, ported unchanged from `filter_experiments/`), then shown.
- Audio links (`web/js/camera/view.js`): loudness → streaks/blocks/noise/slices/ghost opacity; note onsets (spectral flux) → burst + new random seed; brightness → RGB split + slice shift; pitch → slice height (inverse) + ghost offset.
- Filter cost measured in Node: 640×480 → glitch 6.5 ms, slice 0.6 ms, ghost 4.5 ms (all three ≈ 12 ms, OK for 30 fps).
- Tested end to end with a fake Pi (a TCP server replaying a JPEG): frames decode, filters apply, onsets register.
- **● Rec** (`web/js/camera/recorder.js`): MediaRecorder on the processed canvas (native processing width, 30 fps, 8 Mb/s; MP4/H.264 in Chrome, else WebM) plus a separate WAV of the raw Bela samples (32-bit float mono). Both start together. Headless Chrome test: 3 s at 640×480 → 181 KB MP4. The video lags the audio by the camera latency (not measured yet), so you may need to slide the audio a little to line them up.
- First live recording (2026-11-24, Firefox → WebM, real Pi at 820×616): 7 min 36.57 s video vs 7 min 36.61 s WAV (0.04 s apart). Converting to 30 fps CFR duplicated 5 227 of 13 697 frames, i.e. only ~18.5 unique fps reached the recording. Bottleneck not found yet. Firefox records WebM only; convert with the ffmpeg command in `CLAUDE.md` (Gotchas).

## Notes / open items
- Purple/pink cast confirmed: it's the NoIR camera. Options if needed: a grayscale filter (hides the cast), a fixed white balance (`--awb` or `--awbgains`), or lean into it for effects.
- `--listen` serves one client and then stops. For the app, the Pi needs a restart loop or a systemd service.
- End-to-end latency is not measured yet (film a stopwatch on screen and compare).
- For the full field of view, capture in the 1640×1232 mode and scale down, instead of the cropped 640×480 mode.
