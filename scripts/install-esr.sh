#!/usr/bin/env bash
# install-esr.sh — repeatable daily-driver setup WITHOUT AMO signing.
# Installs Firefox ESR user-locally (~/apps, no sudo), creates a dedicated
# test profile with signatures disabled, packs our extension to XPI and
# force-installs it via policies.json. Fully non-interactive, idempotent.
#
#   scripts/install-esr.sh install [--force]   # default
#   scripts/install-esr.sh status
#   scripts/install-esr.sh uninstall
#
# Env overrides: ESR_VER (default 140.16.0), APPS_DIR (default ~/apps),
# PROFILE_NAME (default esr-shared).
set -euo pipefail

ESR_VER="${ESR_VER:-140.16.0}"
APPS_DIR="${APPS_DIR:-$HOME/apps}"
PROFILE_NAME="${PROFILE_NAME:-esr-shared}"
CMD="${1:-install}"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ESR_DIR="$APPS_DIR/firefox-esr"
ESR_BIN="$ESR_DIR/firefox"
LINK_BIN="$HOME/.local/bin/firefox-esr"
PROFILE_DIR="$REPO_ROOT/profiles/$PROFILE_NAME"
DIST_DIR="$ESR_DIR/distribution"
POLICIES="$DIST_DIR/policies.json"
XPI="$REPO_ROOT/dist/ffmcp-native-esr.xpi"
EXT_ID="ffmcp-native@cooperate-browser.local"
BASE_URL="https://download-installer.cdn.mozilla.net/pub/firefox/releases"

usage() { sed -n '2,12p' "$0" | sed 's/^# \?//'; }

esr_version_ok() {
  [[ -x "$ESR_BIN" ]] && "$ESR_BIN" --version 2>/dev/null | grep -qE "1[4-9][0-9]\." || return 1
}

do_status() {
  echo "== esr daily-driver status =="
  if esr_version_ok; then echo "OK   ESR: $("$ESR_BIN" --version)"; else echo "DOWN ESR: missing ($ESR_DIR)"; fi
  [[ -L "$LINK_BIN" ]] && echo "OK   link: $LINK_BIN" || echo "--   link: missing $LINK_BIN"
  [[ -f "$REPO_ROOT/profiles/$PROFILE_NAME/user.js" ]] && echo "OK   profile: profiles/$PROFILE_NAME" || echo "--   profile: missing"
  [[ -f "$POLICIES" ]] && echo "OK   policies: $POLICIES" || echo "--   policies: missing"
  [[ -f "$XPI" ]] && echo "OK   xpi: $XPI" || echo "--   xpi: missing (repack on next install)"
}

do_install() {
  local force=0
  [[ "${1:-}" == "--force" ]] && force=1

  # 1. ESR tarball (skip when present unless --force).
  if [[ "$force" -eq 0 ]] && esr_version_ok; then
    echo "--   ESR already present: $("$ESR_BIN" --version), skipping download."
  else
    local rel="${ESR_VER}esr"
    local sums="$BASE_URL/$rel/SHA256SUMS"
    local tmp; tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' RETURN
    # Newer ESR ships .tar.xz, older .tar.bz2 — probe in order.
    local archive="" fname=""
    for ext in tar.xz tar.bz2; do
      fname="firefox-$rel.$ext"
      if curl -fsSL --retry 3 -o "$tmp/$fname" "$BASE_URL/$rel/linux-x86_64/en-US/$fname"; then
        archive="$ext"; break
      fi
    done
    [[ -n "$archive" ]] || { echo "BŁĄD: brak tarballa dla ESR $ESR_VER" >&2; return 1; }
    echo "Downloading Firefox ESR $ESR_VER ($archive)…"
    curl -fsSL -o "$tmp/SHA256SUMS" "$sums"
    local want got
    want="$(python3 -c "
import sys
target = 'linux-x86_64/en-US/firefox-$rel.$archive'
for line in open('$tmp/SHA256SUMS', encoding='utf-8', errors='replace'):
    parts = line.replace('\r', '').split()
    if len(parts) == 2 and parts[1] == target:
        print(parts[0])
        break
")"
    got="$(sha256sum "$tmp/$fname" | awk '{print $1}')"
    if [[ -z "$want" || "$want" != "$got" ]]; then
      echo "BŁĄD: suma SHA256 niezgodna dla ESR $ESR_VER (want=${want:0:12} got=${got:0:12}, size=$(stat -c%s "$tmp/$fname"))" >&2
      return 1
    fi
    echo "OK   SHA256: $got"
    mkdir -p "$APPS_DIR"
    rm -rf "$ESR_DIR"
    tar xf "$tmp/$fname" -C "$APPS_DIR"
    mv "$APPS_DIR/firefox" "$ESR_DIR"
    mkdir -p "$HOME/.local/bin"
    ln -sf "$ESR_BIN" "$LINK_BIN"
    echo "OK   ESR: $("$ESR_BIN" --version)"
  fi

  # 2. Test profile + signatures off (ESR-only pref; ignored on Release).
  mkdir -p "$PROFILE_DIR"
  cat > "$PROFILE_DIR/user.js" <<'EOF'
user_pref("xpinstall.signatures.required", false);
user_pref("extensions.autoDisableScopes", 0);
EOF
  echo "OK   profile: $PROFILE_DIR"

  # 3. Pack extension to versioned XPI (repack on every install).
  mkdir -p "$(dirname "$XPI")"
  (cd "$REPO_ROOT" && python3 scripts/pack-extension.py --out "$XPI")
  echo "OK   xpi: $XPI"

  # 4. policies.json: force-install unsigned XPI (works on ESR with the pref).
  mkdir -p "$DIST_DIR"
  python3 - "$POLICIES" "$XPI" "$EXT_ID" <<'EOF'
import json, sys
pol_path, xpi, ext_id = sys.argv[1], sys.argv[2], sys.argv[3]
doc = {"policies": {"ExtensionSettings": {ext_id: {
    "installation_mode": "force_installed",
    "install_url": "file://" + xpi,
}}}}
with open(pol_path, "w") as f:
    json.dump(doc, f, indent=2)
print("policies written")
EOF
  echo "OK   policies: $POLICIES"

  # 5. Headless verify: extension must come online via native backend.
  echo "Verifying (headless ESR + native backend)…"
  MOZ_HEADLESS=1 MOZ_NO_REMOTE=1 nohup "$ESR_BIN" --no-remote --profile "$PROFILE_DIR" --headless about:blank > /tmp/esr-verify.log 2>&1 &
  local ff=$!
  local ok=0
  for _ in $(seq 1 20); do
    if FF_BACKEND=native timeout 30 node "$REPO_ROOT/scripts/check-native.mjs" >/tmp/esr-verify-tabs.log 2>&1; then ok=1; break; fi
    sleep 3
  done
  kill "$ff" 2>/dev/null || true
  if [[ "$ok" -eq 1 ]]; then
    echo "OK   native backend sees ESR tabs:"; head -3 /tmp/esr-verify-tabs.log
  else
    echo "BŁĄD: extension not reachable; see /tmp/esr-verify.log + about:policies in ESR GUI." >&2
    return 1
  fi
  echo "== install complete: launch with: firefox-esr -P (profile auto) or: $LINK_BIN --profile $PROFILE_DIR =="
}

do_uninstall() {
  echo "This removes: $LINK_BIN, $ESR_DIR, policies.json."
  echo "Profile $PROFILE_DIR is KEPT unless you confirm deletion."
  read -r -p "Continue? [y/N] " ans
  [[ "$ans" == "y" || "$ans" == "Y" ]] || { echo "Aborted."; return 0; }
  rm -f "$LINK_BIN"
  rm -rf "$ESR_DIR"
  read -r -p "Delete test profile $PROFILE_DIR too? [y/N] " ans2
  [[ "$ans2" == "y" || "$ans2" == "Y" ]] && rm -rf "$PROFILE_DIR" && echo "profile deleted."
  echo "Uninstalled."
}

case "$CMD" in
  install) do_install "${2:-}" ;;
  status) do_status ;;
  uninstall) do_uninstall ;;
  -h|--help|help) usage ;;
  *) echo "Nieznana komenda: $CMD" >&2; exit 2 ;;
esac
