Helpers for running the Bela side of the oscilloscope.

| Script | Purpose |
|---|---|
| `deploy-bela.sh` | Copy, build and run `bela/` on the board, run it without copying, or stop it |

---

## deploy-bela.sh

Sends the Bela code to the board, builds it, and starts it in the background.

### Usage
```bash
scripts/deploy-bela.sh                 # deploy to 192.168.7.2 (default, USB)
scripts/deploy-bela.sh bela.local      # deploy to another host
scripts/deploy-bela.sh run             # run what's already on the board, no copy
scripts/deploy-bela.sh run bela.local
scripts/deploy-bela.sh stop            # stop whatever is running on the board
scripts/deploy-bela.sh stop bela.local
```

### Requirements
- Bela connected and reachable (USB → `192.168.7.2`).
- SSH access as `root` (no password on a default Bela image).
- Run from anywhere: the script finds the project folder by itself.
- Before building, it sets the Bela's clock from the Mac. Bela has no battery-backed clock and boots at an old date (2016), which caused "clock skew" warnings and could skip rebuilding edited files.

