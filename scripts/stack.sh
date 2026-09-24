#!/usr/bin/env bash
# stack.sh — start/stop/status całego stacku PoC:
#   Firefox (--marionette) + geckodriver --connect-existing + MCP bridge.
#
# Użycie:
#   scripts/stack.sh start [--profile poc-shared] [--marionette-port 2828]
#     [--geckodriver-port 4444] [--session-id handoff-1] [--headless]
#     [--geckodriver-bin PATH] [--register-mcp] [--allow-main-profile]
#   scripts/stack.sh stop [--session-id handoff-1]
#   scripts/stack.sh status [--marionette-port 2828] [--geckodriver-port 4444]
#
# Zasady bezpieczeństwa PoC:
# - nigdy nie zabija procesów, których sam nie wystartował (PID-y w logs/),
#   więc główna przeglądarka użytkownika jest bezpieczna;
# - odmawia startu na profilu default/default-release bez --allow-main-profile.
set -euo pipefail

GECKO_PINNED_VER="0.36.0"
CMD="${1:-help}"; shift || true

PROFILE="poc-shared"
MARIONETTE_PORT="2828"
GECKO_PORT="4444"
SESSION_ID="poc-local-1"
HEADLESS=""
GECKO_BIN_OVERRIDE=""
REGISTER_MCP=""
ALLOW_MAIN_PROFILE=""

usage() {
  sed -n '2,17p' "$0" | sed 's/^# \?//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile) PROFILE="$2"; shift 2 ;;
    --marionette-port) MARIONETTE_PORT="$2"; shift 2 ;;
    --geckodriver-port) GECKO_PORT="$2"; shift 2 ;;
    --session-id) SESSION_ID="$2"; shift 2 ;;
    --headless) HEADLESS="1"; shift ;;
    --geckodriver-bin) GECKO_BIN_OVERRIDE="$2"; shift 2 ;;
    --register-mcp) REGISTER_MCP="1"; shift ;;
    --allow-main-profile) ALLOW_MAIN_PROFILE="1"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Nieznana opcja: $1 (patrz: scripts/stack.sh --help)" >&2; exit 2 ;;
  esac
done

STACK_DIR="logs/stack-${SESSION_ID}"
FF_PID_FILE="${STACK_DIR}/firefox.pid"
GECKO_PID_FILE="${STACK_DIR}/geckodriver.pid"

port_listening() {
  # Zwraca 0 gdy coś słucha na 127.0.0.1:$1 (bez twardych zależności).
  (command -v ss >/dev/null && ss -ltn 2>/dev/null | grep -q "127.0.0.1:$1") || \
  (command -v ss >/dev/null && ss -ltn 2>/dev/null | grep -q ":$1 ") || \
  ({ exec 3<>"/dev/tcp/127.0.0.1/$1"; } 2>/dev/null)
}

wait_for_port() {
  local port="$1" timeout_s="$2" label="$3" waited=0
  while ! port_listening "$port"; do
    if [[ "$waited" -ge "$timeout_s" ]]; then
      echo "BŁĄD: ${label} nie wystartował (port ${port}) w ${timeout_s}s." >&2
      return 1
    fi
    sleep 1; waited=$((waited + 1))
  done
  echo "OK: ${label} słucha na porcie ${port}."
}

find_geckodriver() {
  if [[ -n "$GECKO_BIN_OVERRIDE" ]]; then
    [[ -x "$GECKO_BIN_OVERRIDE" ]] || { echo "BŁĄD: --geckodriver-bin '$GECKO_BIN_OVERRIDE' nie istnieje lub nie jest wykonywalny." >&2; return 1; }
    echo "$GECKO_BIN_OVERRIDE"; return 0
  fi
  if command -v geckodriver >/dev/null 2>&1; then command -v geckodriver; return 0; fi
  if [[ -x "$HOME/.local/bin/geckodriver" ]]; then echo "$HOME/.local/bin/geckodriver"; return 0; fi
  if [[ -x "/tmp/geckodriver" ]]; then echo "/tmp/geckodriver"; return 0; fi
  return 1
}

download_geckodriver() {
  local arch
  case "$(uname -m)" in
    x86_64) arch="linux64" ;;
    aarch64|arm64) arch="linux-aarch64" ;;
    *) echo "BŁĄD: nieobsługiwana architektura $(uname -m) — pobierz geckodrivera ręcznie z https://github.com/mozilla/geckodriver/releases" >&2; return 1 ;;
  esac
  local url="https://github.com/mozilla/geckodriver/releases/download/v${GECKO_PINNED_VER}/geckodriver-v${GECKO_PINNED_VER}-${arch}.tar.gz"
  local tmpdir dest="$HOME/.local/bin"
  tmpdir="$(mktemp -d)"
  trap 'rm -rf "$tmpdir"' RETURN
  echo "Pobieram geckodriver v${GECKO_PINNED_VER} (${arch})…"
  curl -fsSL -o "${tmpdir}/gd.tar.gz" "$url" || { echo "BŁĄD: pobieranie z $url nie powiodło się." >&2; return 1; }
  tar xzf "${tmpdir}/gd.tar.gz" -C "$tmpdir"
  mkdir -p "$dest"
  install -m 755 "${tmpdir}/geckodriver" "${dest}/geckodriver"
  echo "Zainstalowano: ${dest}/geckodriver ($("${dest}/geckodriver" --version | head -1))"
  echo "$dest/geckodriver"
}

ensure_geckodriver() {
  local found
  if found="$(find_geckodriver)"; then echo "$found"; return 0; fi
  echo "Nie znaleziono geckodrivera w PATH ani w ~/.local/bin i /tmp — pobieram v${GECKO_PINNED_VER}…" >&2
  download_geckodriver
}

guard_profile() {
  case "$PROFILE" in
    default|default-release|Default)
      if [[ -z "$ALLOW_MAIN_PROFILE" ]]; then
        echo "BŁĄD: profil '$PROFILE' wygląda na Twój GŁÓWNY profil." >&2
        echo "PoC ma władzę nad podpiętym profilem (ciasteczka, sesje) — użyj profilu testowego," >&2
        echo "np. --profile poc-shared, albo świadomie dodaj --allow-main-profile." >&2
        return 1
      fi
      echo "OSTRZEŻENIE: start na głównym profilu (świadoma flaga --allow-main-profile)." >&2
      ;;
  esac
}

do_status() {
  local rc=0
  echo "== stack status =="
  if port_listening "$MARIONETTE_PORT"; then echo "OK   Firefox/Marionette : $MARIONETTE_PORT"; else echo "DOWN Firefox/Marionette : $MARIONETTE_PORT"; rc=1; fi
  if port_listening "$GECKO_PORT"; then echo "OK   geckodriver        : $GECKO_PORT"; else echo "DOWN geckodriver        : $GECKO_PORT"; rc=1; fi
  if [[ -f "$FF_PID_FILE" ]]; then
    local pid; pid="$(cat "$FF_PID_FILE")"
    if kill -0 "$pid" 2>/dev/null; then echo "OK   firefox.pid=${pid} (żyje)"; else echo "STALE firefox.pid=${pid} (nie żyje)"; fi
  else
    echo "--   brak ${FF_PID_FILE} (stack nie startowany tym skryptem lub inny SESSION_ID)"
  fi
  if [[ -f "$GECKO_PID_FILE" ]]; then
    local pid; pid="$(cat "$GECKO_PID_FILE")"
    if kill -0 "$pid" 2>/dev/null; then echo "OK   geckodriver.pid=${pid} (żyje)"; else echo "STALE geckodriver.pid=${pid} (nie żyje)"; fi
  else
    echo "--   brak ${GECKO_PID_FILE}"
  fi
  if [[ -d "$STACK_DIR" ]]; then echo "--   logi:"; tail -n 3 "${STACK_DIR}"/*.log 2>/dev/null || true; fi
  return "$rc"
}

stop_pid_file() {
  local pidfile="$1" label="$2"
  if [[ ! -f "$pidfile" ]]; then echo "--   $label: brak $pidfile, nic do zatrzymania."; return 0; fi
  local pid; pid="$(cat "$pidfile")"
  if kill -0 "$pid" 2>/dev/null; then
    echo "Zatrzymuję $label (PID $pid)…"
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 10); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
    if kill -0 "$pid" 2>/dev/null; then echo "OSTRZEŻENIE: $label (PID $pid) nie zakończył się — ubijam SIGKILL."; kill -9 "$pid" 2>/dev/null || true; fi
  else
    echo "--   $label (PID $pid) już nie żyje."
  fi
  rm -f "$pidfile"
}

do_stop() {
  echo "== stack stop (SESSION_ID=${SESSION_ID}) =="
  stop_pid_file "$GECKO_PID_FILE" "geckodriver"
  stop_pid_file "$FF_PID_FILE" "firefox"
  echo "Gotowe. Mostek MCP (foreground) zatrzymaj przez Ctrl+C we własnym terminalu."
}

register_mcp() {
  local repo_root bridge
  repo_root="$(cd "$(dirname "$0")/.." && pwd)"
  bridge="${repo_root}/dist/src/index.js"
  if [[ ! -f "$bridge" ]]; then echo "--   pomijam rejestrację MCP: najpierw 'npm run build' (brak $bridge)."; return 0; fi
  if command -v claude >/dev/null 2>&1; then
    echo "Rejestruję klienta MCP (claude mcp add firefox-shared)…"
    claude mcp add firefox-shared -- node "$bridge" || echo "OSTRZEŻENIE: rejestracja nie powiodła się — zarejestruj ręcznie (patrz niżej)."
  else
    echo "Brak CLI 'claude' — zarejestruj ręcznie jedną z komend:"
    echo "  claude mcp add firefox-shared -- node $bridge"
    echo "  npx @modelcontextprotocol/inspector node $bridge"
  fi
}

do_start() {
  guard_profile || exit 1
  local gecko_bin
  gecko_bin="$(ensure_geckodriver)" || exit 1
  echo "geckodriver: $gecko_bin ($("$gecko_bin" --version | head -1))"
  mkdir -p "$STACK_DIR"

  if port_listening "$MARIONETTE_PORT"; then
    echo "--   port $MARIONETTE_PORT już zajęty — zakładam, że Twój Firefox z --marionette już działa; nie startuję drugiego."
  else
    # Katalog profilu zamiast -P <nazwa>: Firefox tworzy katalog automatycznie
    # i nigdy nie blokuje się w Profile Managerze (co robi -P przy brakującym profilu).
    local repo_root profile_dir
    repo_root="$(cd "$(dirname "$0")/.." && pwd)"
    case "$PROFILE" in
      /*) profile_dir="$PROFILE" ;;
      *) profile_dir="${repo_root}/profiles/${PROFILE}" ;;
    esac
    mkdir -p "$profile_dir"
    echo "Startuję Firefoksa: --marionette --profile $profile_dir ${HEADLESS:+(headless)}"
    local ff_args=(--no-remote --marionette --profile "$profile_dir")
    [[ -n "$HEADLESS" ]] && ff_args+=(--headless)
    MOZ_NO_REMOTE=1 MOZ_HEADLESS=${HEADLESS:+1} nohup firefox "${ff_args[@]}" about:blank >"${STACK_DIR}/firefox.log" 2>&1 &
    echo "$!" >"$FF_PID_FILE"
    wait_for_port "$MARIONETTE_PORT" 30 "Firefox/Marionette" || { echo "Log: tail ${STACK_DIR}/firefox.log" >&2; exit 1; }
  fi

  if port_listening "$GECKO_PORT"; then
    echo "--   port $GECKO_PORT już zajęty — zakładam własny geckodriver; nie startuję drugiego."
  else
    echo "Startuję geckodrivera: --connect-existing --marionette-port $MARIONETTE_PORT --port $GECKO_PORT"
    nohup "$gecko_bin" --connect-existing --marionette-port "$MARIONETTE_PORT" --port "$GECKO_PORT" >"${STACK_DIR}/geckodriver.log" 2>&1 &
    echo "$!" >"$GECKO_PID_FILE"
    wait_for_port "$GECKO_PORT" 10 "geckodriver" || { echo "Log: tail ${STACK_DIR}/geckodriver.log" >&2; exit 1; }
  fi

  echo "Buduję mostek (npm run build)…"
  (cd "$(dirname "$0")/.." && npm run build) || exit 1

  [[ -n "$REGISTER_MCP" ]] && register_mcp

  echo ""
  echo "== stack gotowy — startuję mostek MCP (Ctrl+C zatrzymuje mostek; 'scripts/stack.sh stop --session-id ${SESSION_ID}' gasi resztę) =="
  cleanup() {
    echo ""; echo "Mostek zatrzymany. Gaszenie procesów stacku…"
    stop_pid_file "$GECKO_PID_FILE" "geckodriver" || true
    stop_pid_file "$FF_PID_FILE" "firefox" || true
  }
  trap cleanup SIGINT SIGTERM
  GECKODRIVER_URL="http://127.0.0.1:${GECKO_PORT}" \
  SESSION_ID="$SESSION_ID" \
  SESSION_LOG_PATH="logs/stack-${SESSION_ID}.jsonl" \
    npm start --prefix "$(dirname "$0")/.."
}

case "$CMD" in
  start) do_start ;;
  stop) do_stop ;;
  status) do_status ;;
  help|-h|--help|"") usage ;;
  *) echo "Nieznana komenda: $CMD (start|stop|status)" >&2; exit 2 ;;
esac
