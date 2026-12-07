#!/usr/bin/env bash
# stack.sh — start/stop/status całego stacku:
#   --backend native (default): zwykły Firefox + host --standalone + mostek MCP.
#   --backend marionette: Firefox --marionette + geckodriver + mostek (oracle).
#
# Użycie:
#   scripts/stack.sh [--backend native|marionette] start [--profile esr-shared]
#     [--session-id handoff-1] [--headless] [--register-mcp] [--allow-main-profile]
#     [--marionette-port 2828] [--geckodriver-port 4444] [--geckodriver-bin PATH]
# Przeglądarka zawsze ESR (plain-Release path reverted).
#   scripts/stack.sh [--backend native|marionette] stop [--session-id handoff-1]
#   scripts/stack.sh [--backend native|marionette] status [...]
#   scripts/stack.sh host-stop   # zatrzymaj współdzielony host (wszystkie sesje!)
#
# Wiele sesji: host jest singletonem (logs/.native-host.lock). Pierwszy mostek
# uruchamia go sam, kolejne tylko się podłączają po TCP 8767. stack.sh nie
# spawnuje duplikatu, gdy porty już są zajęte.
#
# Zasady bezpieczeństwa PoC:
# - nigdy nie zabija procesów, których sam nie wystartował (PID-y w logs/),
#   więc główna przeglądarka użytkownika jest bezpieczna;
# - odmawia startu na profilu default/default-release bez --allow-main-profile.
set -euo pipefail

GECKO_PINNED_VER="0.36.0"
NATIVE_WS_PORT="8765"
NATIVE_TCP_PORT="8767"

BACKEND="native"
PROFILE="poc-shared"
MARIONETTE_PORT="2828"
GECKO_PORT="4444"
SESSION_ID="poc-local-1"
HEADLESS=""
GECKO_BIN_OVERRIDE=""
REGISTER_MCP=""
ALLOW_MAIN_PROFILE=""

# Global flags may precede the command: collect them first (after defaults).
while [[ $# -gt 0 ]]; do
  case "$1" in
    --backend) BACKEND="$2"; shift 2 ;;
    --session-id) SESSION_ID="$2"; shift 2 ;;
    --profile) PROFILE="$2"; shift 2 ;;
    --headless) HEADLESS="1"; shift ;;
    --marionette-port) MARIONETTE_PORT="$2"; shift 2 ;;
    --geckodriver-port) GECKO_PORT="$2"; shift 2 ;;
    --geckodriver-bin) GECKO_BIN_OVERRIDE="$2"; shift 2 ;;
    --register-mcp) REGISTER_MCP="1"; shift ;;
    --allow-main-profile) ALLOW_MAIN_PROFILE="1"; shift ;;
    *) break ;;
  esac
done
CMD="${1:-help}"
[[ $# -gt 0 ]] && shift || true

usage() {
  sed -n '2,17p' "$0" | sed 's/^# \?//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --backend) BACKEND="$2"; shift 2 ;;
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
HOST_PID_FILE="${STACK_DIR}/native-host.pid"
BACKEND_FILE="${STACK_DIR}/backend"

stack_backend() {
  # Recorded backend wins (running stack); otherwise the CLI flag.
  if [[ -f "$BACKEND_FILE" ]]; then cat "$BACKEND_FILE"; else echo "$BACKEND"; fi
}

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

pid_alive_msg() {
  local pidfile="$1" label="$2"
  if [[ ! -f "$pidfile" ]]; then echo "--   brak $pidfile"; return 0; fi
  local pid; pid="$(cat "$pidfile")"
  if kill -0 "$pid" 2>/dev/null; then echo "OK   ${label}.pid=${pid} (żyje)"; else echo "STALE ${label}.pid=${pid} (nie żyje)"; fi
}

do_status() {
  local rc=0 mode
  mode="$(stack_backend)"
  echo "== stack status (backend=${mode}) =="
  if [[ "$mode" == "native" ]]; then
    if [[ -f "$FF_PID_FILE" ]] && kill -0 "$(cat "$FF_PID_FILE")" 2>/dev/null; then
      echo "OK   Firefox (zwykły, bez flag)"
    else
      echo "DOWN Firefox (zwykły)"; rc=1
    fi
    if port_listening "$NATIVE_WS_PORT" && port_listening "$NATIVE_TCP_PORT"; then
      echo "OK   host --standalone  : $NATIVE_WS_PORT/$NATIVE_TCP_PORT"
    else
      echo "DOWN host (ws $NATIVE_WS_PORT / tcp $NATIVE_TCP_PORT)"; rc=1
    fi
    pid_alive_msg "$HOST_PID_FILE" "native-host"
    pid_alive_msg "$FF_PID_FILE" "firefox"
  else
    if port_listening "$MARIONETTE_PORT"; then echo "OK   Firefox/Marionette : $MARIONETTE_PORT"; else echo "DOWN Firefox/Marionette : $MARIONETTE_PORT"; rc=1; fi
    if port_listening "$GECKO_PORT"; then echo "OK   geckodriver        : $GECKO_PORT"; else echo "DOWN geckodriver        : $GECKO_PORT"; rc=1; fi
    pid_alive_msg "$FF_PID_FILE" "firefox"
    pid_alive_msg "$GECKO_PID_FILE" "geckodriver"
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
  local mode
  mode="$(stack_backend)"
  echo "== stack stop (SESSION_ID=${SESSION_ID}, backend=${mode}) =="
  if [[ "$mode" == "native" ]]; then
    stop_pid_file "$HOST_PID_FILE" "native-host"
    stop_pid_file "$FF_PID_FILE" "firefox"
  else
    stop_pid_file "$GECKO_PID_FILE" "geckodriver"
    stop_pid_file "$FF_PID_FILE" "firefox"
  fi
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

resolve_profile_dir() {
  # Katalog profilu zamiast -P <nazwa>: Firefox tworzy katalog automatycznie
  # i nigdy nie blokuje się w Profile Managerze (co robi -P przy brakującym profilu).
  local repo_root
  repo_root="$(cd "$(dirname "$0")/.." && pwd)"
  case "$PROFILE" in
    /*) echo "$PROFILE" ;;
    *) echo "${repo_root}/profiles/${PROFILE}" ;;
  esac
}

find_firefox_bin() {
  # ESR-only (plain-Release path reverted: unsigned permanent install is
  # unworkable and agents spiralled duplicate windows).
  if command -v firefox-esr >/dev/null 2>&1; then command -v firefox-esr; return 0; fi
  if [[ -x "$HOME/.local/bin/firefox-esr" ]]; then echo "$HOME/.local/bin/firefox-esr"; return 0; fi
  echo "BŁĄD: brak firefox-esr. Uruchom: scripts/install-esr.sh install." >&2
  return 1
}

wait_for_proc() {
  local pid="$1" timeout_s="$2" label="$3" waited=0
  while kill -0 "$pid" 2>/dev/null; do
    if [[ "$waited" -ge "$timeout_s" ]]; then
      echo "OK: ${label} (PID ${pid}) żyje po ${timeout_s}s."
      return 0
    fi
    sleep 1; waited=$((waited + 1))
  done
  echo "BŁĄD: ${label} (PID ${pid}) zmarł w ${waited}s. Log: tail ${STACK_DIR}/firefox.log" >&2
  return 1
}

do_start_native() {
  guard_profile || exit 1
  local repo_root profile_dir ff_bin
  repo_root="$(cd "$(dirname "$0")/.." && pwd)"
  profile_dir="$(resolve_profile_dir)"
  ff_bin="$(find_firefox_bin)" || { echo "BŁĄD: brak Firefoksa (firefox-esr ani firefox). Najpierw scripts/install-esr.sh install." >&2; exit 1; }
  mkdir -p "$STACK_DIR" "$profile_dir"
  echo "$BACKEND" >"$BACKEND_FILE"

  # Profile/binary version guard: ESR refuses profiles touched by newer
  # Release (and vice versa) with a 1-second death. Fail fast instead.
  if [[ -f "$profile_dir/compatibility.ini" ]]; then
    local prof_ver bin_ver
    prof_ver="$(grep -i '^LastVersion=' "$profile_dir/compatibility.ini" | head -1 | cut -d= -f2 | cut -d. -f1 || echo "")"
    bin_ver="$("$ff_bin" --version 2>/dev/null | grep -oE '[0-9]+' | head -1 || echo "")"
    if [[ -n "$prof_ver" && -n "$bin_ver" && "$prof_ver" != "$bin_ver" ]]; then
      echo "BŁĄD: profil $profile_dir był używany przez Firefoksa $prof_ver, a startujesz $bin_ver." >&2
      echo "  Firefox odmawia profilu z nowszej wersji. Użyj osobnego profilu, np.:" >&2
      echo "    scripts/stack.sh start --profile esr-shared   (dla ESR)" >&2
      echo "    scripts/stack.sh start --profile poc-shared --backend marionette   (dla Release 156)" >&2
      exit 1
    fi
  fi

  # Unsigned force-install needs signatures off (ESR-only pref).
  # Appended once; never touches other prefs. Test profiles expected
  # (main profiles are blocked by guard_profile without explicit consent).
  if ! grep -q "xpinstall.signatures.required" "$profile_dir/user.js" 2>/dev/null; then
    echo 'user_pref("xpinstall.signatures.required", false);' >>"$profile_dir/user.js"
    echo "--   user.js: signatures off for unsigned force-install (ESR)."
  fi

  # Extension presence gate: policies-installed (ESR prod) or loud warning.
  local ff_real esr_home_policies=""
  ff_real="$(readlink -f "$ff_bin" 2>/dev/null || echo "$ff_bin")"
  if [[ "$ff_real" == */firefox-esr/firefox ]]; then
    esr_home_policies="$(dirname "$ff_real")/distribution/policies.json"
  fi
  if [[ -n "$esr_home_policies" && -f "$esr_home_policies" ]]; then
    echo "--   policies.json obecne (instalacja trwała, ESR)."
  else
    echo "OSTRZEŻENIE: brak policies.json — rozszerzenie musi być załadowane ręcznie" >&2
    echo "  (about:debugging → Load Temporary Add-on, dev-only) albo scripts/install-esr.sh install." >&2
  fi

  echo "Startuję Firefoksa (ZWYKŁY, bez flag): $ff_bin --profile $profile_dir ${HEADLESS:+(headless)}"
  local ff_args=(--no-remote --profile "$profile_dir")
  [[ -n "$HEADLESS" ]] && ff_args+=(--headless)
  MOZ_NO_REMOTE=1 MOZ_HEADLESS=${HEADLESS:+1} nohup "$ff_bin" "${ff_args[@]}" about:blank >"${STACK_DIR}/firefox.log" 2>&1 &
  echo "$!" >"$FF_PID_FILE"
  wait_for_proc "$(cat "$FF_PID_FILE")" 15 "Firefox" || exit 1

  local ws_up=0 tcp_up=0
  port_listening "$NATIVE_WS_PORT" && ws_up=1
  port_listening "$NATIVE_TCP_PORT" && tcp_up=1
  if [[ "$ws_up" == "1" && "$tcp_up" == "1" ]]; then
    echo "--   host już działa ($NATIVE_WS_PORT/$NATIVE_TCP_PORT) — podłączam się, nie spawnuję duplikatu."
  elif [[ "$ws_up" != "$tcp_up" ]]; then
    echo "BŁĄD: tylko jeden z portów $NATIVE_WS_PORT/$NATIVE_TCP_PORT słucha — host w stanie niepełnym. Sprawdź: scripts/stack.sh status" >&2
    exit 1
  else
    echo "Startuję hosta: python3 native/host.py --standalone"
    FF_NATIVE_WS_PORT="$NATIVE_WS_PORT" FF_NATIVE_TCP_PORT="$NATIVE_TCP_PORT" \
      nohup python3 "$repo_root/native/host.py" --standalone >"${STACK_DIR}/native-host.log" 2>&1 &
    echo "$!" >"$HOST_PID_FILE"
    wait_for_port "$NATIVE_WS_PORT" 10 "host-ws" || { echo "Log: tail ${STACK_DIR}/native-host.log" >&2; exit 1; }
    wait_for_port "$NATIVE_TCP_PORT" 10 "host-tcp" || { echo "Log: tail ${STACK_DIR}/native-host.log" >&2; exit 1; }
  fi

  start_bridge_native
}

start_bridge_native() {
  local repo_root
  repo_root="$(cd "$(dirname "$0")/.." && pwd)"
  echo "Buduję mostek (npm run build)…"
  (cd "$repo_root" && npm run build) || exit 1
  [[ -n "$REGISTER_MCP" ]] && register_mcp
  echo ""
  echo "== stack gotowy (native) — startuję mostek MCP (Ctrl+C zatrzymuje mostek; 'scripts/stack.sh stop --session-id ${SESSION_ID}' gasi resztę) =="
  cleanup_native() {
    echo ""; echo "Mostek zatrzymany. Gaszenie procesów stacku…"
    stop_pid_file "$HOST_PID_FILE" "native-host" || true
    stop_pid_file "$FF_PID_FILE" "firefox" || true
  }
  trap cleanup_native SIGINT SIGTERM
  FF_BACKEND=native \
  SESSION_ID="$SESSION_ID" \
  SESSION_LOG_PATH="logs/stack-${SESSION_ID}.jsonl" \
    npm start --prefix "$repo_root"
}

do_start() {
  if [[ "$BACKEND" == "native" ]]; then do_start_native; return; fi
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

host_pid_by_port() {
  # Lockfile can go stale (crashed bridge); the listening socket is the
  # authoritative source for a running standalone host.
  local line pid=""
  if command -v ss >/dev/null 2>&1; then
    line="$(ss -ltnp 2>/dev/null | grep -E "127\.0\.0\.1:${1}[[:space:]]" | head -1 || true)"
    pid="$(printf '%s' "$line" | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2 || true)"
  fi
  echo "$pid"
}

is_our_host() {
  # Safety: never SIGTERM a PID that is not OUR host.py --standalone.
  local pid="$1"
  [[ -r "/proc/$pid/cmdline" ]] || return 1
  tr '\0' ' ' < "/proc/$pid/cmdline" | grep -q 'host.py.*--standalone'
}

do_host_stop() {
  local lock="logs/.native-host.lock" pid by_port
  pid="$(cat "$lock" 2>/dev/null || true)"
  if [[ -z "$pid" ]] || ! kill -0 "$pid" 2>/dev/null || ! is_our_host "$pid"; then
    by_port="$(host_pid_by_port "$NATIVE_WS_PORT")"
    if [[ -n "$by_port" ]] && is_our_host "$by_port"; then
      echo "--   lockfile nie wskazuje na żywego hosta; znalazłem go po porcie: $by_port"
      pid="$by_port"
    else
      echo "--   brak działającego hosta do zatrzymania."
      rm -f "$lock"
      return 0
    fi
  fi
  if ! is_our_host "$pid"; then
    echo "BŁĄD: PID $pid nie jest host.py --standalone — nie zabijam obcego procesu." >&2
    return 1
  fi
  echo "UWAGA: zatrzymuję WSPÓŁDZIELONY host (PID $pid) — odłączą się WSZYSTKIE sesje MCP."
  kill "$pid" 2>/dev/null || true
  for _ in $(seq 1 10); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
  if kill -0 "$pid" 2>/dev/null; then echo "Wymuszam SIGKILL."; kill -9 "$pid" 2>/dev/null || true; fi
  rm -f "$lock"
}

case "$CMD" in
  start) do_start ;;
  stop) do_stop ;;
  status) do_status ;;
  host-stop) do_host_stop ;;
  help|-h|--help|"") usage ;;
  *) echo "Nieznana komenda: $CMD (start|stop|status|host-stop)" >&2; exit 2 ;;
esac
