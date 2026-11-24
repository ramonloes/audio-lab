#!/usr/bin/env bash
# Copy bela/ to the board, build it and run it in the background.
# Usage: scripts/deploy-bela.sh [host]        copy + build + run (default host: 192.168.7.2)
#        scripts/deploy-bela.sh run [host]    run what's already on the board (no copy)
#        scripts/deploy-bela.sh stop [host]
set -euo pipefail

PROJECT="mavis_scope"
MODE="deploy"
if [[ "${1:-}" == "stop" || "${1:-}" == "run" ]]; then
  MODE="$1"
  shift
fi
HOST="${1:-192.168.7.2}"

if [[ "$MODE" == "stop" ]]; then
  ssh "root@$HOST" "make -C /root/Bela stop"
  exit 0
fi

# Bela has no battery-backed clock (boots at an old date). Sync it to this Mac so make's
# timestamp checks are correct and edited files always get rebuilt.
ssh "root@$HOST" "date -u -s @$(date -u +%s) > /dev/null"

if [[ "$MODE" == "deploy" ]]; then
  DIR="$(cd "$(dirname "$0")/.." && pwd)"
  ssh "root@$HOST" "mkdir -p /root/Bela/projects/$PROJECT"
  scp "$DIR/bela/render.cpp" "$DIR/bela/settings.json" "root@$HOST:/root/Bela/projects/$PROJECT/"
else
  ssh "root@$HOST" "test -f /root/Bela/projects/$PROJECT/render.cpp" ||
    { echo "$PROJECT is not on $HOST yet. Run scripts/deploy-bela.sh first." >&2; exit 1; }
fi

# runscreen only rebuilds if the sources changed, so 'run' starts almost immediately.
ssh "root@$HOST" "make -C /root/Bela PROJECT=$PROJECT CL='-I0,0 -I1,0' runscreen"
echo "Running $PROJECT on $HOST. Logs: ssh root@$HOST 'screen -r Bela'"
