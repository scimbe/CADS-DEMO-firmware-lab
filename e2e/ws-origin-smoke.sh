#!/usr/bin/env bash
# code-server WebSocket Origin contract against a real image.
#
#   e2e/ws-origin-smoke.sh <image ref>
#
# Starts the image the way the portal does (--auth none behind a proxy) and runs
# e2e/ws-origin-probe.py against code-server directly: X-Forwarded-Port 443 with
# an https Origin must upgrade (101), X-Forwarded-Port 80 must be refused (403).
# Works for the pinned code-server base image as well as for the built lab images.
# Needs docker, python3, curl. Creates and removes only the container named below.
set -euo pipefail

IMAGE="${1:?usage: ws-origin-smoke.sh <image ref>}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTAINER="ws-origin-smoke-$$"
PORT="${WS_ORIGIN_PORT:-18099}"

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$CONTAINER" -p "127.0.0.1:$PORT:8080" "$IMAGE" \
  --bind-addr 0.0.0.0:8080 --auth none --disable-workspace-trust --disable-telemetry --disable-update-check >/dev/null
for i in $(seq 1 90); do
  curl -fsS -o /dev/null "http://127.0.0.1:$PORT/healthz" 2>/dev/null && break
  [ "$i" = 90 ] && { echo "FAIL - no /healthz"; docker logs "$CONTAINER" 2>&1 | tail -30; exit 1; }
  sleep 1
done
docker exec "$CONTAINER" code-server --version | head -1 | sed 's/^/code-server /'
python3 "$HERE/ws-origin-probe.py" "127.0.0.1:$PORT" || { rc=$?; docker logs "$CONTAINER" 2>&1 | tail -20; exit "$rc"; }
