# Basics

## Goal
Learn how an analog synthesizer works by looking at its signal on a Bela-based oscilloscope.

## Hardware
- **Moog Mavis**: semi-modular analog mono synth (signal source).
- **Bela**: low-latency audio/sensor board running on a BeagleBone (signal capture + analysis).

## Connections
```
Moog Mavis (headphone / VCA out) ──► Bela audio input
```
- The signal is taken after the VCA, i.e. the final output of the synth voice.
- Bela audio inputs are line-level and AC-coupled: DC and very slow signals (e.g. LFOs, envelopes) won't show up accurately.
- Keep the Mavis volume moderate. The headphone out is amplified and can clip the Bela input.
- The Mavis goes into the Bela **left** input (channel 0). The scope project sets Bela input gain to 0 dB (Bela's default is +10 dB).
- Bela is reached over USB at `192.168.7.2` (`ssh root@192.168.7.2`).

## Raspberry Pi camera
- Pi on the local network, reached as `campi`, an alias defined in `~/.ssh/config` (outside the repo). See [Camera.md](Camera.md).
- OS: Debian 13 (trixie). Camera commands are `rpicam-*`.
- Camera: Camera Module v2 **NoIR** (Sony IMX219, 3280×2464). No IR filter, so colors have a pink/purple cast. Verified 2026-11-20 with `rpicam-hello --list-cameras` and a test photo.
- Modes: 640×480 is a center crop (narrow view, up to 206 fps). 1640×1232 is the full view (up to 41 fps). 1920×1080 is cropped (47 fps).

## Signal path (inside the Mavis)
```
VCO ──► VCF ──► VCA ──► Out ──► Bela
         ▲        ▲
       EG/LFO   EG/LFO
```
- **VCO** (oscillator): makes the raw waveform and sets the pitch.
- **VCF** (filter): shapes the tone by removing frequencies.
- **VCA** (amplifier): controls loudness over time.
- **EG / LFO**: modulation sources (envelope, low-frequency oscillator).

## Notes
- To look at control voltages (CV) instead of audio, use the Bela **analog inputs** (DC-coupled, 0–4.096 V). Eurorack-level signals (±5 V) need scaling/offset first.
