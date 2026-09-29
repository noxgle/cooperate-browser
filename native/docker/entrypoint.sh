#!/usr/bin/env bash
# ffstack entrypoint: host --standalone first, then plain Firefox GUI.
# Forwards SIGTERM to both; container lifetime = firefox lifetime.
set -euo pipefail

PROFILE_DIR="${FF_PROFILE_DIR:-/home/ubuntu/esr-shared}"
mkdir -p "$PROFILE_DIR"
# Seed prefs on first boot only (never overwrite an existing profile).
if [[ ! -f "$PROFILE_DIR/user.js" ]]; then
  cp /opt/ffmcp/profile-template/user.js "$PROFILE_DIR/user.js"
fi

python3 /opt/ffmcp/host.py --standalone &
HOST_PID=$!

cleanup() {
  kill "$HOST_PID" 2>/dev/null || true
  kill "$FF_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup TERM INT

/opt/firefox-esr/firefox --no-remote --profile "$PROFILE_DIR" about:blank &
FF_PID=$!

wait "$FF_PID"
FF_RC=$?
kill "$HOST_PID" 2>/dev/null || true
exit "$FF_RC"
